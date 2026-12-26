# Repository Guidelines (`satyanarayanjewellery/shop`)

## Shop profile & shipped pages

- **Contact details live only in `shop-config.js`.** Never hardcode a phone, WhatsApp number,
  e-mail or street address in `index.html`, `app.js`, `admin/app.js` or the legal page. When the owner
  supplies real details, edit that file (blank values are hidden from customers, not faked).
- The storefront ships as separate classic files, not one inline blob: `index.html` is markup only,
  its code is `app.js`, its CSS is `styles.css`, and the theme toggle is `customer-theme.js`.
  `legal.html`/`offline.html` load `legal.js`/`offline.js`. Both pages carry a CSP meta with
  `script-src 'self'`, so never add an inline `<script>` or `<style>` block to a shipped page.
- `legal.html`, `offline.html`, `shop-config.js` and `catalog/media/*` are shipped assets:
  add any new page/script/stylesheet to the matching `SHELL` precache array in `sw.js` (or
  `admin/sw.js`), or the Site & Asset Audit Bot will fail the build. `sw.js` also lists the
  storefront code/style files in `SHELL_ASSET_NAMES`; a new top-level `.js`/`.css` needs
  adding there too, so it is fetched network-first and still answers offline.
- `catalog/products.json` starts as sample data (`"sample": true`). Keep the field when
  replacing samples so the showroom can tell real inventory from demo pieces.
- Keep `test/shop-profile-and-ops.test.mjs` in sync: it pins the contact card IDs, language
  dictionary coverage, sample-media integrity, security.txt shape and admin restore/audit
  helpers.
- **Style the owner app with tokens only.** `admin/styles.css` opens with the design-system
  token layer (`:root` = Studio Onyx, `:root[data-theme='light']` = Showroom Ivory). Add a
  token instead of a raw hex inside a component; `test/admin-redesign.test.mjs` fails on
  hard-coded colours and on any text token below WCAG AA 4.5:1 in either theme. The theme
  bootstrap lives in `admin/boot.js` (precached by `admin/sw.js`) — never inline it, the
  CSP meta would block it. The five-section tab bar is desktop-only (`≥1024px`); the phone
  home renders the `#catalog/#exchanges/#accuracy/#settings` launcher instead.

## Dependabot triage & auto-approval

`.github/workflows/dependabot-auto-merge.yml` runs on `pull_request_target` for Dependabot PRs
targeting `main`; `.github/scripts/dependabot-auto-merge.mjs` approves and squash-merges only
PRs that are restricted to `.github/` workflow and action files and are non-major. Everything
else is left for a human.

The approval is gated by **repository policy, not just token scope**: *Settings → Actions →
General → "Allow GitHub Actions to create and approve pull requests"* must stay enabled. When
it is off, GitHub answers the review with a 422, the triage logs a warning naming that setting,
merges without an approving review, and repeats the note on the PR. So switching that checkbox
off degrades the bot *silently* — if approvals stop appearing on Dependabot PRs, check the
checkbox before digging into the workflow. Verified end to end (approve → wait for checks →
squash-merge, unattended) on 2026-12-19 with PR #154.

## Mandatory Version Increment Rule (`+1` at end on every update)

Whenever updating any application code, styles, service workers, scripts, or tests in this repository, **always increment the trailing version number by `+1` once per update / pull request** before committing:

```bash
npm run version:bump
```

What `npm run version:bump` (`scripts/bump-version.mjs`) updates in lockstep:
- **`package.json`**: increments `"version"` by `+1` at the end (e.g. `1.1.00` → `1.1.01`, `1.1.09` → `1.1.10`). The end always has two digits; after `99` the middle number goes up (`1.1.99` → `1.2.00`).
- **Customer Storefront (`app.js`, `index.html`)**: updates the `APP_VERSION` constant in `app.js` and all `[data-customer-version]` badges in `index.html` to the normal version (`v1.1.XX`, never `Beta`).
- **Admin Desk PWA (`admin/index.html`, `admin/app.js`) & Inline Admin Suite (`app.js`)**: updates `ADMIN_APP_VERSION` and all `[data-admin-version]` badges to the Beta version (`v1.1.XX Beta`).
- **Service Workers (`sw.js`, `admin/sw.js`)**: increments both `sj-price-desk-vN` and `sj-admin-desk-vN` cache versions by `+1` so installed PWAs refresh cleanly.
- **Android wrapper (`android/app/build.gradle`)**: sets the F-Droid build's `versionName` to the normal version and `versionCode` to `major*10000 + minor*100 + patch` (e.g. `1.1.08` → `10108`). F-Droid extracts both with regex, so they stay literal numbers in the file; the bumper rewrites them with the rest. The wrapper bundles only the customer shell — never `admin/` (see `docs/FDROID.md`).
- **iOS wrapper (`ios/Version.xcconfig`)**: sets `MARKETING_VERSION` to the normal version and `CURRENT_PROJECT_VERSION` to the same `major*10000 + minor*100 + patch` build number. Literal numbers in the file — the bumper rewrites them and `npm run version:verify` enforces them. The customer wrapper bundles only the customer shell — never `admin/`; the admin wrapper bundles nothing and loads the desk live (see `ios/README.md`).

The bump counts from `origin/main`, not from your branch: running it again in the same PR changes nothing, and running it on a branch that overshot brings it back to `+1`.

CI (`node scripts/bump-version.mjs --check-updated origin/main` and `npm test`) strictly verifies both version synchronization and the `+1` increment against `main`. `npm run check` runs the same gate locally, uncommitted edits included, so run it before you push.

Changes that never reach the shipped PWAs are exempt from the bump: `.github/`, `.gitignore`, `.gitleaks.toml`, `LICENSE`, top-level `*.md`, `docs/`, and `catalog/`-only edits. Dependabot PRs therefore pass CI without a version change.

If `main` moves while your PR is open and another PR consumes the version number you bumped to, the gate cannot pass on its own: merge `origin/main` into your branch, then run `npm run version:bump` again so your update lands on the next number (and gets fresh Service Worker cache names).
