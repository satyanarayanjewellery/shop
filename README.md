# Satyanarayan Jewellers — Live Gold & Silver Price Desk

Zero-build, live gold & silver bullion price desk PWA for **Satyanarayan Jewellers, Cuttack** —
retail rates per gram and per 10g for 999/995/916/750 purity, ex-GST and incl. 3% GST,
with charts, a jewellery calculator, counter billing and the Mintu assistant.

## Live apps

| App | URL |
| --- | --- |
| **Customer Price Desk** (public PWA) | https://satyanarayanjewellery.github.io/shop/ |
| **Admin Desk** (private PWA) | https://satyanarayanjewellery.github.io/shop/admin/ |

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.html` | Customer storefront — live rates board, charts, tools, catalogue, news & Mintu |
| `admin/` | Admin Desk PWA — counter billing, inventory, upload studio, accuracy & statutory settings |
| `catalog/products.json` | Published jewellery catalogue manifest (managed from the Admin Upload Studio) |
| `catalog/statutory-rates.json` | Data-driven import duty, GST & Cuttack retail board spread — editable without a code change |
| `sw.js`, `admin/sw.js` | Offline app-shell service workers (isolated scopes & cache namespaces) |
| `manifest.webmanifest`, `admin/manifest.webmanifest` | PWA manifests (two disjoint apps) |
| `scripts/` | Version bumper & syntax checker |
| `test/` | Node test suite (`node --test`, 120+ tests) |
| `.github/` | CI, security, release & audit automation |
| `AGENTS.md` | Repository guidelines, incl. the mandatory `+1` version rule |
| `SECURITY_TESTING.md` | Security testing notes & procedures |

## Features

**Customer desk** — live gold & silver retail board (per gram / 10g, four purities,
ex-GST & incl. GST), USD/INR and global spot feeds with freshness labels, interactive
charts, price calculator (percentage / per-gram / flat making charges), old gold &
silver exchange estimator, GST bill estimates, jewellery catalogue, market news and
the Mintu chat assistant. Fully installable and usable offline as a PWA.

**Admin desk** — counter billing & GST bill slips, smart inventory with auto-pricing,
order book with advance rate-locks, photo/video upload studio, exchange comparison
against 100+ bullion markets, market accuracy & price parity calibration, statutory
duty & GST editor, showroom QR price tags, and daily rate broadcast.

## Architecture

- **Zero build step** — plain HTML/CSS/JS served straight from GitHub Pages (`main` branch root).
- **Data-driven pricing** — duty, GST and the Cuttack retail spread load from
  `catalog/statutory-rates.json` (validated at runtime with safe ranges), so a policy
  change is a data edit, not a code release.
- **Two isolated PWAs** — customer (`/shop/`) and admin (`/shop/admin/`) have disjoint
  manifest IDs, separate service workers and non-overlapping cache namespaces.
- **Versioned in lockstep** — one trailing version (`1.0.x`) drives the customer badge
  (`v1.0.x`), admin badges (`v1.0.x Beta`) and both service-worker cache names.
  Every update bumps it by exactly `+1` — see [`AGENTS.md`](AGENTS.md).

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
npm run check         # version sync + syntax + full suite (what CI runs)
npm run test:security # security & session regression suites only
```

## Releases & versioning

- `npm run version:bump` increments the trailing version by `+1` across `package.json`,
  both PWAs and both service workers — run it **once per update / pull request**.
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

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
