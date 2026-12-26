@AGENTS.md

# Satyanarayan Jewellers — Claude Code Operating Guide

Zero-build PWA shop for Satyanarayan Jewellers, Cuttack. Two isolated apps, no bundler, no framework, no `node_modules` — plain HTML/CSS/JS served from GitHub Pages (`main` branch).

- **Customer desk:** `index.html` (markup) + `app.js` (code) + `styles.css` + `customer-theme.js` + `sw.js` + `manifest.webmanifest` → https://satyanarayanjewellery.github.io/shop/
- **Admin desk:** `admin/index.html` + `admin/app.js` + `admin/styles.css` + `admin/sw.js` → https://satyanarayanjewellery.github.io/shop/admin/

## File map — read this before touching code

| File | Lines | What it is | Danger |
|---|---|---|---|
| `index.html` | 1,675 | Customer storefront **markup only** — rates board, charts, calculator, catalogue, Mintu, i18n (EN/ଓଡ଼ିଆ/हिन्दी) | No inline `<style>` or code: both live in the files below (CSP `script-src 'self'`). |
| `app.js` | 9,551 | Customer storefront **code**, classic script loaded `defer` | **MONOLITH — never read whole file.** `grep -n` first, then read the window. Holds `APP_VERSION` and the hidden Admin Studio markup. |
| `styles.css` | 647 | Customer storefront CSS (was an inline `<style>`) | Keep the class set; `test/app-improvements.test.mjs` pins it. |
| `customer-theme.js` | 24 | Customer light/dark toggle, classic script loaded `defer` | Stays classic and deferred so it runs after `app.js`. |
| `admin/app.js` | 5,938 | Admin desk logic: billing, inventory, uploads, audit log, backup/restore | **MONOLITH — same rule.** Grep first, read windows only. |
| `admin/styles.css` | 1,770 | Admin design tokens (`:root` = Studio Onyx, `:root[data-theme='light']` = Showroom Ivory) | Tokens only — no raw hex in components (test fails). |
| `admin/index.html` | 1,593 | Admin markup: sections, tabs, modals | Check `[data-admin-version]` badges when bumping. |
| `shop-config.js` | 204 | **Single source of truth** for phone / WhatsApp / email / address / hours / geo | Only place contact details may live. |
| `sw.js` / `admin/sw.js` | ~200 each | Service workers, isolated scopes & cache namespaces | Every new shipped asset must be added to `SHELL` precache or Site Audit Bot fails. |
| `catalog/statutory-rates.json` | — | Import duty, GST, Cuttack retail spread (data-driven pricing) | Prefer data edit over code change for rate policy. |
| `catalog/products.json` | — | Published catalogue (`"sample": true` = demo) | Keep `sample` field when replacing samples. |
| `scripts/bump-version.mjs` | 340 | Version bumper + verifier | Run `npm run version:bump`, never hand-edit versions. |
| `scripts/check-syntax.mjs` | 37 | Compiles (never executes) all shipped scripts | Run via `npm run check:syntax`. |
| `test/*.test.mjs` | 21 files | **The real spec.** 300 tests pin pricing math, colours, versions, SW, security, bots | Read the relevant test file *before* changing behaviour. |

## Golden rules (CI fails if you break these)

1. **Contact details only in `shop-config.js`.** Never hardcode phone/WhatsApp/email/address in `index.html`, `app.js`, `admin/app.js`, or `legal.html`. Blank = hidden from customers, never faked.
2. **Mandatory `+1` version bump, once per PR** for any shipped code/style/SW/script/test change: run `npm run version:bump` (updates `package.json`, both PWAs, both SW cache names in lockstep). Exempt: `.github/`, `.gitignore`, `.gitleaks.toml`, `LICENSE`, top-level `*.md`, `docs/`, `catalog/`-only edits. If `main` moved and consumed your number, merge `origin/main` and bump again.
3. **Service-worker precache:** any new page/script/asset → add to the matching `SHELL` array in `sw.js` or `admin/sw.js`.
4. **Admin CSS = tokens only.** Add a token in `admin/styles.css`, never a raw hex in a component. Every text token must clear WCAG AA 4.5:1 in *both* themes (`test/admin-redesign.test.mjs` enforces this). Theme bootstrap is `admin/boot.js` — never inline it (CSP blocks it).
5. **Zero-build, zero deps.** No bundler, no framework, no new npm dependencies. Node ≥22 is only for tests/scripts.
6. **No secrets, ever.** No API keys/credentials in client files. CSP whitelist only required domains. See `SECURITY_TESTING.md`.
7. **Tests are spec.** If a test fails, fix the code — don't weaken the test unless the behaviour change is intentional and you update the test in the same PR.

## How to work here without Claude going dumb

Claude Code fails on this repo for predictable reasons. Avoid them:

- **Never ask it to "read the whole repo" or "fix everything".** `app.js` + `admin/app.js` alone are ~15.5k lines. Scope every task to **one file, one function, one behaviour**.
- **Always grep first.** Good prompt shape: `In app.js, find function X (grep -n), read only that window, then change Y. Expected: Z. Test: test/<file>.test.mjs.`
- **Read the test first.** Most "dumb" edits break a pinned rule (colour token, version string, precache entry, price parity). The test file tells you the rule.
- **Use plan mode for anything >20 lines.** Ask for a plan + file list first, approve, then let it code.
- **One change → `npm test` → review diff → commit.** The hook in `.claude/settings.json` already runs `npm test` after every Write/Edit — expect edits to be slow, don't disable it.
- **Check the diff yourself.** Claude is confident even when wrong. `git diff` before every commit.
- **If it loops or rewrites unrelated code, stop it** (`Esc`), narrow the prompt, and restart from `git checkout -- <file>`.

## Mandatory checklist before every commit

```bash
npm run version:bump   # shipped change only — see rule 2
npm test               # full suite (pricing, PWAs, security, bots, versions)
npm run check          # version sync + bump gate + syntax + full suite (what CI runs)
git diff               # review — no unrelated rewrites, no secrets
```

Local dev (no build needed):

```bash
python3 -m http.server 8080
# customer: http://localhost:8080/   admin: http://localhost:8080/admin/
```

## Copy-paste prompts that work on this repo

**Small bug fix:**
```
Fix <bug> in <file>. First grep for <functionName> and read only that window.
Also read test/<relevant>.test.mjs. Change only what's needed, then run npm test.
Do not bump version yet — I'll review the diff first.
```

**New feature:**
```
Plan first (no code yet): list files to touch, tests to update, SW precache impact,
and version-bump impact. Wait for my approval.
```

**Admin UI change:**
```
In admin/, add <thing>. Use design tokens from admin/styles.css only (no raw hex),
keep WCAG AA in both themes, keep the phone launcher (no new tab-bar item below 1024px).
Check test/admin-redesign.test.mjs before coding.
```

**Price / rate change:**
```
Prefer editing catalog/statutory-rates.json over code. If code must change,
check test/price-parity.test.mjs and test/refresh-cadence.test.mjs first.
```

**Shop profile / contact change:**
```
Edit shop-config.js only. Verify it flows to the storefront strip, JSON-LD,
legal page and Admin completeness check. Run test/shop-profile-and-ops.test.mjs.
```

## Skills

- `.claude/skills/satyanarayan-shop/` — repo overview + quick checklist (auto-loaded)
- `.claude/skills/release-shop/` — safe release flow: test → bump → commit → push to `main` (ask before pushing)

## Development Workflow

- **Test before commit**: Always run `npm test` before every commit to verify changes pass all tests.
- **Version bump before release**: Run `npm run version:bump` before any release to increment version numbers across all shipped assets.
- **Deploy**: Deployment is done by pushing to the `main` branch (GitHub Pages).
- **Single settings file**: `shop-config.js` is the only settings file for the shop profile. Never hardcode contact details elsewhere.
- **Security**: Never commit secret API keys or credentials to the repository.
