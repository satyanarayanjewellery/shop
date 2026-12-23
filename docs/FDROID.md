# Publishing SJ Price Desk on F-Droid

F-Droid is the free-software Android app store. Publishing there costs
**₹0 forever** — no developer fee, no commission — in exchange for meeting
F-Droid's rules. This app is unusually well placed for it: the source is public
under Apache-2.0, there are no accounts, ads or trackers, and `android/`
contains a dependency-free wrapper built exactly the way F-Droid builds it.

> Honest expectation-setting: F-Droid's audience is privacy/open-source
> enthusiasts worldwide, not walk-in jewellery customers in Cuttack. Treat
> F-Droid as free, trusted distribution and credibility — the PWA install link
> (and Google Play, if you later pay the one-time $25) remain how customers
> will actually find the app.

## Two routes

| Route | Cost | Review | Who can install |
|---|---|---|---|
| **A. Your own F-Droid repo** (recommended first) | Free | None — you are the repo | Anyone you give the repo URL to; they add it inside the F-Droid app |
| **B. Main F-Droid repo** (f-droid.org) | Free | Manual review by volunteers; typically weeks | Every F-Droid user, searchable in the default catalogue |

Route A is the standard stepping stone: publish today, gather users, then
submit the same build to Route B (or to the curated IzzyOnDroid repo) when ready.

## What is already in this repository

| Requirement | Status |
|---|---|
| Free/open-source licence | ✅ `LICENSE` (Apache-2.0) |
| Public source code | ✅ this GitHub repository |
| No proprietary dependencies | ✅ `android/` uses framework APIs only — no Google Play services, Firebase, AndroidX or analytics |
| Builds from source with command-line Gradle | ✅ `android/` + system Gradle 8.9 / JDK 17 (the `.github/workflows/android.yml` workflow runs the identical build) |
| App works without the network | ✅ the PWA shell is bundled into the APK (`syncWebAssets`); live-first data (shop profile, catalogue) falls back to the bundled copy offline |
| Native features beyond a website wrapper | ✅ native dialer/mail/WhatsApp/maps hand-off, real downloads, fullscreen video, Admin Desk path blocked (`MainActivity.java`) |
| Store listing text | ✅ `fastlane/metadata/android/en-US/` |
| Unique application ID from a public domain | ✅ `io.github.satyanarayanjewellery.pricedesk` |
| Version tags for auto-updates | ✅ the Release Bot tags every version (`v1.1.08`, …) on merge to `main` |
| Phone screenshots | ❌ **still to do** — capture real ones on a device/emulator into `fastlane/metadata/android/en-US/images/phoneScreenshots/` |
| Declared network dependence | ✅ `NonFreeNet` anti-feature declared in the draft metadata (live rates/catalogue come from GitHub Pages and public market APIs) |

Notes for reviewers, if asked: a plain Trusted Web Activity or live-URL
WebView is **not** used, because F-Droid requires the shipped code to be the
app. The Admin Desk (`admin/`) is intentionally excluded from the bundle and
blocked at runtime — it is a private counter tool, not part of the customer app.

## Route A — your own F-Droid repo (fastest)

1. Build a **signed** APK (your own key; never commit it):
   `cd android && gradle :app:assembleRelease`, then sign with `apksigner`
   using a keystore kept outside this repository, or build the debug variant
   for a quick internal test.
2. Follow the official guide *“Setup an F-Droid App Repo”*
   (<https://f-droid.org/docs/Setup_an_F-Droid_App_Repo/>) with fdroidserver:
   initialise a repo, place the APK in its `repo/` folder, run
   `fdroid update` to generate the signed index, and serve the folder over
   HTTPS (GitHub Pages works).
3. In the F-Droid app: *Settings → Repositories → +* and add your repo URL.
   Share that URL/QR code — only people who add it see the app.

## Route B — main F-Droid repo (the real listing)

1. Merge the Android-wrapper change to `main`; the Release Bot will tag it
   (`v1.1.08` for the first submission). F-Droid auto-updates from those tags
   afterwards (`AutoUpdateMode: Version`, `UpdateCheckMode: Tags`).
2. Add real phone screenshots (see table above) and a changelog entry per
   release at `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`
   (the repo's `+1` version rule already bumps `versionName`/`versionCode` in
   lockstep via `scripts/bump-version.mjs`).
3. Fork [`fdroid/fdroiddata`](https://gitlab.com/fdroid/fdroiddata), copy
   `android/fdroid/io.github.satyanarayanjewellery.pricedesk.yml` to
   `metadata/` there, and replace the `commit:` placeholder with the full
   40-character hash of the tagged commit (`git rev-list -n 1 v1.1.08`).
4. Install fdroidserver and validate locally:
   `fdroid lint io.github.satyanarayanjewellery.pricedesk`, then a test build
   (`fdroid build …`). F-Droid rebuilds the app from source on their servers
   and signs it — that is also why the release build here stays unsigned.
5. Open a merge request titled `New App: SJ Price Desk` with the `New App`
   label and answer the reviewers' questions. Expect back-and-forth; a thin
   “website wrapper” objection is the usual hurdle, and the bundled-offline
   build plus the native behaviours listed above are the answer to it.
6. After acceptance, every normal version bump + tag produces an F-Droid
   update automatically. No action needed per release beyond the changelog.

## versionCode mapping

`versionCode = major × 10000 + minor × 100 + patch` (e.g. `1.1.08` → `10108`),
maintained by `npm run version:bump`. It stays monotonic across the
`1.1.99 → 1.2.00` rollover, which F-Droid requires for updates to install.
