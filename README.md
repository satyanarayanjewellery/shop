# Satyanarayan Jewellers — Live Gold & Silver Price Desk

Zero-build, live gold & silver bullion price desk PWA for **Satyanarayan Jewellers, Cuttack** —
retail rates per gram and per 10g for 999/995/916/750 purity, ex-GST and incl. 3% GST,
with charts, a jewellery calculator, counter billing and the Mintu assistant.

## Live apps

| App | URL |
| --- | --- |
| **Customer Price Desk** (public PWA) | https://satyanarayanjewellery.github.io/shop/ |
| **Admin Desk** (private PWA) | https://satyanarayanjewellery.github.io/shop/admin/ |

Both apps are also available as installable, dependency-free Android APKs from the
shop's own F-Droid repository at <https://satyanarayanjewellery.github.io/shop/fdroid/repo/> —
**SJ Price Desk** (customer) and **SJ Admin Desk** (owner). See `docs/FDROID.md`.
If Google Play Protect warns *“Harmful app blocked”* on a direct APK download, verify
the file's SHA-256 against the repo index before choosing *Install anyway* — see
`docs/PLAY_PROTECT_APPEAL.md`.

Both apps are also available as installable, dependency-free **iPhone apps** (WKWebView
wrappers) in `ios/`: **SJ Price Desk** (customer — bundled shell, works fully offline) and
**SJ Admin Desk** (owner — loads the Admin PWA live from GitHub Pages). Build them on a
Mac with Xcode — see [`ios/README.md`](ios/README.md) for build steps and free vs.
TestFlight install paths.

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.html` | Customer storefront markup — rates board, charts, tools, catalogue, news, Mintu & language switch |
| `app.js` | Customer storefront code (classic script, deferred) — pricing, feeds, charts, catalogue, i18n, Mintu |
| `styles.css` | Customer storefront stylesheet |
| `customer-theme.js` | Customer light/dark theme toggle (classic script, deferred) |
| `shop-config.js` | **Shop profile** — the single editable source for phone, WhatsApp, email, address, hours & languages |
| `legal.html` | Privacy policy, terms of use, pricing, returns/exchange, shipping and grievance contact |
| `offline.html` | Dedicated offline shell used when a navigation fails with no network |
| `admin/` | Owner (Admin Desk) PWA — Studio Onyx / Showroom Ivory themes, counter billing, inventory, upload studio, audit log, backup restore, accuracy & statutory settings |
| `admin/boot.js` | First-paint theme bootstrap + `beforeinstallprompt` capture (precached by `admin/sw.js`) |
| `ios/` | **iPhone apps** — two dependency-free WKWebView wrappers: `SJPriceDesk.xcodeproj` (customer — bundled shell, offline-first, `SJNative` notification bridge) and `SJAdminDesk.xcodeproj` (owner — loads the Admin PWA live, bundles nothing); see `ios/README.md` |
| `catalog/products.json` | Published jewellery catalogue manifest (managed from the Admin Upload Studio) |
| `catalog/media/` | Published jewellery photos/videos referenced by the catalogue |
| `.well-known/security.txt` | RFC 9116 vulnerability-disclosure contact |
| `catalog/statutory-rates.json` | Data-driven import duty, GST & Cuttack retail board spread — editable without a code change |
| `sw.js`, `admin/sw.js` | Offline app-shell service workers (isolated scopes & cache namespaces) |
| `manifest.webmanifest`, `admin/manifest.webmanifest` | PWA manifests (two disjoint apps) |
| `scripts/` | Version bumper & syntax checker |
| `test/` | Node test suite (`node --test`, 346 tests) |
| `.github/` | CI, security, release & audit automation |
| `AGENTS.md` | Repository guidelines, incl. the mandatory `+1` version rule |
| `SECURITY_TESTING.md` | Security testing notes & procedures |

## Features

**Customer desk** — live gold & silver retail board (per gram / 10g, four purities,
ex-GST & incl. GST), USD/INR and global spot feeds with freshness labels, interactive
charts, price calculator (percentage / per-gram / flat making charges), old gold &
silver exchange estimator, GST bill estimates, jewellery catalogue, market news and
the Mintu chat assistant, popular coin/bar presets (incl. tola/bhori) in the calculator, a shareable rate-card image for WhatsApp Status, and WhatsApp visit/video booking against the published IST hours, and on-device price alerts (metal, direction and ₹/gram target) checked against the live board while the desk is open. The live board paints each metal the moment its own feed lands —
a slow silver quote no longer holds the gold prices on skeletons; the waiting half shows ₹--
and fills in as soon as that quote arrives. The rates footer also reports how long the last
live REST sync took, in milliseconds. Fully installable and usable offline as a PWA.

**Owner app design** — the Admin Desk ships one token layer (`admin/styles.css`) with two
themes: **Studio Onyx** (default, deep espresso-and-gold, built for a dim counter) and
**Showroom Ivory** (warm paper, deep gold, easier to read in daylight). The header's
sun/moon button switches themes in one tap and the choice is remembered on the device;
first paint is themed by `admin/boot.js` so an installed app never flashes. The Desk home
is a dashboard: a serif "Today at the counter" board leads with the 22K gold and 999
silver figures, a purity ladder, an instrument-strip KPI row and a quick-action rail
(bills, orders, uploads, calculators, rate broadcast). Below 1024 px the five-tab bar is
replaced by an "All sections" launcher so phones get full-width tap targets. Headings are
set in a serif display face, numeral-heavy cards keep a tabular/mono voice, and every text
token clears WCAG AA 4.5:1 on every surface in both themes (pinned by
`test/admin-redesign.test.mjs`).

**Admin desk** — counter billing & GST bill slips, smart inventory with auto-pricing,
order book with advance rate-locks, photo/video upload studio, exchange comparison
against 100+ bullion markets, market accuracy & price parity calibration, statutory
duty & GST editor, showroom QR price tags, and daily rate broadcast. Operations extras:
low-stock alerts with a printable inventory sheet, a device-local audit log of every
publish/delete/reprice/restore, JSON backup **restore**, and on-device customer crash/usage
diagnostics (LCP, CLS and the last live-fetch duration).

**Trust & accessibility** — a "Visit the showroom" strip at the top of the collection carrying
the published address, a live IST open/closed pill and Call / WhatsApp / Directions actions
(each one hidden when its detail is unpublished), WhatsApp enquiry from product cards
(rendered only when the number is published), privacy & terms pages, English / ଓଡ଼ିଆ / हिन्दी
language switch, deep-linkable views (`#shop`, `#charts`, `#news`, `#tools`), a text equivalent
for the bullion chart, and four PWA shortcuts.

> **Catalogue note:** `catalog/products.json` holds the published catalogue. Demo records are
> flagged `"sample": true` so the showroom can tell them apart from real inventory; manage
> real pieces from the Admin Upload Studio.

## Shop profile (`shop-config.js`)

Every contact detail lives in one file so no phone number is ever hardcoded in either PWA:

```js
whatsapp: '9583201185',             // 10-digit mobile that receives enquiries
phone: '+91 95832 01185',           // display/callable number
email: '',                          // TODO enquiry mailbox
address: {
  street: 'Plot D37, Sector 7, Markat Nagar (CDA)',
  locality: 'Cuttack', region: 'Odisha', postalCode: '753014', country: 'IN'
},
geo: null,                          // TODO { lat, lng } for an exact map pin
hours: [ /* 0 = Sunday … 6 = Saturday */ ]
```

Fill a value in and it flows automatically to: WhatsApp enquiry messages from product cards,
the storefront "Visit the showroom" strip (address, IST open/closed state, call, WhatsApp and
directions), the `JewelryStore` JSON-LD (telephone, e-mail, hours, map), the legal-page contact
block, both printed counter slips, and the Admin *Shop Profile* completeness check. Until a
value is set the UI hides the action rather than showing a broken or invented number. Only the
enquiry mailbox and an exact map pin are still outstanding.

## Privacy & data

The app has no accounts, no cookies and no third-party analytics. Wishlist, language, saved
rates and a 50-entry local crash log stay in `localStorage`; the storefront's diagnostics are
readable from the Admin desk (Tools & Rules → PWA & Security) and are never uploaded unless a
`analyticsEndpoint` is explicitly set in `shop-config.js`. Full disclosure lives at
[`legal.html`](legal.html).

## Architecture

- **Zero build step** — plain HTML/CSS/JS served straight from GitHub Pages (`main` branch root).
- **Data-driven pricing** — duty, GST and the Cuttack retail spread load from
  `catalog/statutory-rates.json` (validated at runtime with safe ranges), so a policy
  change is a data edit, not a code release.
- **Two isolated PWAs** — customer (`/shop/`) and admin (`/shop/admin/`) have disjoint
  manifest IDs, separate service workers and non-overlapping cache namespaces.
- **Versioned in lockstep** — one trailing version (`1.1.xx`) drives the customer badge
  (`v1.1.xx`), admin badges (`v1.1.xx Beta`) and both service-worker cache names.
  Every update bumps it by exactly `+1` (`1.1.99` → `1.2.00`) — see [`AGENTS.md`](AGENTS.md).

## Local development

No build or install needed — serve the repository root statically:

```bash
python3 -m http.server 8080
# or: npx serve .
```

Then open http://localhost:8080/ (customer) and http://localhost:8080/admin/ (admin).
Node.js ≥ 22 is required for the test suite and scripts only.

## Tests & checks

```bash
npm test              # full test suite (pricing math, PWAs, security, bots, versions)
npm run check         # version sync + bump gate + syntax + full suite (what CI runs)
npm run test:security # security & session regression suites only
```

## What is intentionally out of scope

This is a static GitHub Pages app, so it has no server-side cart, payment gateway, customer
accounts or cross-device sync. Orders are captured at the counter / on WhatsApp and billed in
the Admin desk; an online payment flow would need a backend (and PCI-compliant handling) and is
deliberately not faked here.

## Releases & versioning

- `npm run version:bump` increments the trailing version by `+1` across `package.json`,
  both PWAs, both service workers and the iOS wrappers (`ios/Version.xcconfig`, shared by both) —
  run it **once per update / pull request**.
- `npm run version:verify` checks that everything is in sync (CI runs this too).
- A Release Bot publishes a GitHub release (e.g. *v1.0.17 — Customer v1.0.17 · Admin v1.0.17 Beta*)
  on every merge to `main`.

## Automation

| Workflow | What it does |
| --- | --- |
| **CI** | Version sync + `+1` gate, syntax check, full test suite |
| **Security** | CodeQL, gitleaks secret scan (SARIF upload), security regression tests |
| **App Check Bot** | Triages CI/security failures on PRs, weekly health digest |
| **Site & Asset Audit Bot** | Asset/link integrity, SW precache & manifest icon checks, headless browser smoke, pinned-tool freshness |
| **Release Bot** | Tags + GitHub releases from the merged version |
| **PR Labeler / Dependabot auto-merge** | Area labels and safe dependency updates (SHA-pinned actions) |
| **iOS** | Builds both iPhone wrappers for the Simulator on macOS 15 to prove they compile; verifies the customer bundle contents and that the admin app bundles nothing |

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
