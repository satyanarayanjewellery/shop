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
| No tracking, no hidden switches | ✅ the nine `activity-alias` launcher entries exist only so the home-screen icon can wear the season (see *Seasonal launcher icons* below); one is enabled at a time, nothing is downloaded, and PackageManager is touched only when the season changes |
| Store listing text | ✅ `fastlane/metadata/android/en-US/` |
| Unique application ID from a public domain | ✅ `io.github.satyanarayanjewellery.pricedesk` |
| Version tags for auto-updates | ✅ the Release Bot tags every version (`v1.1.11`, …) on merge to `main` |
| Phone screenshots | ❌ **still to do** — capture real ones on a device/emulator into `fastlane/metadata/android/en-US/images/phoneScreenshots/` |
| Declared network dependence | ✅ `NonFreeNet` anti-feature declared in the draft metadata (live rates/catalogue come from GitHub Pages and public market APIs) |

## Seasonal launcher icons

Android has no API for redrawing an app icon while the app runs. The supported
workaround is a set of `activity-alias` entries in `AndroidManifest.xml`, each
pointing at the same `MainActivity` but carrying its own icon; enabling exactly
one of them decides what the launcher draws. Both apps declare nine:

`LauncherDefault` (the undressed lockup, enabled on a fresh install) plus
`LauncherSanta`, `LauncherNewYear`, `LauncherHoli`, `LauncherUtkal`,
`LauncherRaja`, `LauncherTricolour` and `LauncherDiya`.

`MainActivity.syncLauncherIcon()` runs once in `onCreate`, works out the season
from `java.util.Calendar` with the month table described here,
and switches only when the answer differs from the alias recorded in
SharedPreferences — so a normal launch never touches `PackageManager`.

The seven seasonal icons are finished pieces of artwork committed as image
assets: a WebP foreground in `drawable-nodpi/` for adaptive icons, plus a 192px
PNG in `mipmap-xxxhdpi/` for API 24-25 devices, which predate adaptive icons.
The four plain months keep the shop's original launcher artwork untouched
(`drawable-nodpi/ic_launcher_foreground.png`). Nothing is generated or
downloaded at runtime, and the app still ships only framework APIs.

No permission is involved, nothing leaves the device, and the app works exactly
as before if a launcher ignores the change.

Notes for reviewers, if asked: a plain Trusted Web Activity or live-URL
WebView is **not** used, because F-Droid requires the shipped code to be the
app. The customer app (`android/app`) bundles the customer PWA offline and
**blocks** the Admin Desk path at runtime. The Admin Desk has its own wrapper
(`android/admin`) that loads the private Admin PWA **live** from GitHub Pages;
nothing private is bundled into either APK, and the admin PWA's own service
worker still provides offline use after the first open.

## Route A — your own F-Droid repo (fastest, automated)

Implemented in `.github/workflows/android.yml`. **Every version bump merged to
`main`** automatically does everything — no manual publishing needed once the
signing secrets are set. A **manual** run (Actions → *Android (F-Droid)* →
*Run workflow*) is only needed for the initial signing-key bootstrap:

1. Builds the release APK **signed** with the keystore from the
   `ANDROID_RELEASE_KEYSTORE_*` repository secrets (see bootstrap below;
   locally: set those env vars and run `gradle :app:assembleRelease`).
2. Runs fdroidserver (`fdroid update`) over the signed APK to generate the
   signed index, and commits the generated files to `fdroid/repo/` on `main`
   (the commits are excluded from the workflow's own `push` path filter, so
   they cannot trigger a publish loop).
   GitHub Pages then serves them at
   <https://satyanarayanjewellery.github.io/shop/fdroid/repo/>.
   F-Droid picks up the new versionCode and installs the update in place.
3. Anyone with the F-Droid app adds that URL under
   *Settings → Repositories → +*, verifies the signing fingerprint F-Droid
   shows on first add, and can then install/update **SJ Price Desk** from
   inside F-Droid like any other listing. Share the URL/QR code — only
   people who add the repo see the app.

The same signed release APKs are also attached to each version's GitHub
Release (`sj-price-desk-<version>.apk` and
`sj-price-desk-admin-<version>.apk`, identical files/hashes to the ones in
`fdroid/repo/`), so a phone can download and install the current build
directly from the Release page without F-Droid. The `*-debug.apk` assets on
that page are **test builds only**, signed with the throwaway debug key:
never install one over a release install (Android will reject it — different
signer — and it can never receive release updates), and never index a debug
APK in the F-Droid repo. If F-Droid on a phone shows an old version with
*“Signature mismatch, can't install”*, that phone pinned the repo's first
(bootstrap) certificate — remove the repo in F-Droid
(*Settings → Repositories*), re-add it verifying the fingerprint above, and
reinstall once; export an Admin Desk JSON backup first if the old-signed
app has to be uninstalled.

**Google Play Protect may warn on browser installs.** Because the wrappers
declare `REQUEST_INSTALL_PACKAGES` /
`UPDATE_PACKAGES_WITHOUT_USER_ACTION` for their own self-updates (below),
Play Protect can show *“Harmful app blocked”* for a direct APK download
even though the file is the shop's own signed build. Verify the file's
SHA-256 against `fdroid/repo/index-v1.json` before tapping
*Install anyway*, and see [`PLAY_PROTECT_APPEAL.md`](PLAY_PROTECT_APPEAL.md)
for the filed false-positive appeal pack (hashes, certificate fingerprint,
and the permission justification). Each publish also auto-generates a
fresh appeal pack (`play-protect-appeal-v<version>.txt` in the run summary,
the `play-protect-appeal-pack` artifact, and the Release assets) via
`.github/scripts/play-protect-appeal.mjs` — with an automatic VirusTotal
upload when the `VIRUSTOTAL_API_KEY` secret is set — so a repeated appeal
for a new version is only the owner's signed-in form submit.

### In-app updates (customer v1.1.16+, admin v1.1.17+)

Both APKs also update themselves without the F-Droid app: on launch they check
`fdroid/repo/index-v1.json` on every launch/resume, and when they find a
higher `versionCode` signed with the **same certificate** as the installed app,
they download their official APK in the background, verify its SHA-256 against
the index, and hand it to Android's installer. That is an **in-place update** —
no uninstall, and all local preferences/alerts (customer) or
inventory/bills/audit log/settings (admin) stay intact. Installs signed with a
different key (such as the old debug APK) are detected and shown a one-time
uninstall/reinstall explanation instead. With F-Droid's *Automatic updates*
enabled, the F-Droid client can still install updates silently as before.

From **v1.1.18+**, both APKs enforce a **mandatory update gate**: whenever a
newer version is published, the old install does not open the desk at all — it
shows a full-screen "Update required" screen. The gate is remembered locally so
an outdated app stays blocked even if it is reopened offline; it clears
automatically once the updated version launches.

**One tap, or none (v1.1.31+, restored in v1.1.36).** The gate no longer waits
for an in-app **Update** press: it starts the verified download and Android's
installer by itself the moment it appears. There are only two possible
endings, and neither needs a second press in the app:

> **v1.1.33–v1.1.34 regression:** those two releases removed the silent
> attempt and forced `USER_ACTION_REQUIRED` on every device. On an Infinix
> (XOS) phone the download then finished with **no Install screen at all** —
> the confirm hand-off never surfaced, in both apps. v1.1.36 restores
> silent-first, retries once with user action when Android/OEM refuses
> silence, launches the confirm screen via the typed `EXTRA_INTENT` extra
> (API 33+) with a classic-installer fallback when it is missing or will not
> open, and serves that fallback APK as a granted `content://` Uri through
> the apps' private `UpdateApkProvider` (a `file://` install intent throws
> `FileUriExposedException` on Android 7+ and was previously swallowed as
> "nothing happens").

| What Android does | Presses on the phone |
| --- | --- |
| Grants the silent session (`USER_ACTION_NOT_REQUIRED`) | **none** — the desk restarts on the new version |
| Still wants its own confirmation | **one** — Android's **Install** button |

The gate keeps an **Update** button for an explicit retry after a failed or
cancelled attempt (it is *not* re-opened automatically on every resume, which
would trap the user in a dialog loop), and one dim line under it names the
reason the silent path was not taken on that phone.

**Why a phone can still ask, and how to get to zero taps.** Android only skips
its confirmation when *all* of the documented `setRequireUserAction`
conditions hold:

- Android 12 (API 31) or newer;
- the installer holds `REQUEST_INSTALL_PACKAGES` ("Install unknown apps"
  allowed for the app) and declares `UPDATE_PACKAGES_WITHOUT_USER_ACTION`
  (both manifests do);
- the session asks for `USER_ACTION_NOT_REQUIRED` (the wrapper always does on
  12+);
- the installer is the update owner, the installer of record, **or the app is
  updating itself** — which is this case, so a copy first installed from a
  browser or file manager is not disqualified;
- the installed app's `targetSdk` clears Android's moving floor (29 on 12, 30
  on 13, 31 on 14, 33 on 15, 34 on 16, 35 on 17). `targetSdk 35` is shipped, so
  every release so far qualifies — but the floor keeps rising, which is why the
  wrapper keeps the confirmation path handled.

When Android refuses — Android 11 or older, an OEM firmware such as
Xiaomi/HyperOS (MIUI), Infinix/XOS or ColorOS aborting the session or
swallowing the confirm screen, update ownership
enforcement held by a store, or the target-SDK floor rising past the shipped
build — the session retries once asking for user action and Android's own
**Install** screen appears. That screen is a system security confirmation no
app code can bypass: tap-free installs on a phone belong to Google Play (and,
from Android 17 QPR2, to stores in Google's Registered App Stores programme).
The in-app updater's promise is therefore "**at most one tap, and the app
starts it for you**", not "no taps on every phone".

Phones still running **v1.1.27 or older** cannot install the fix through their
own broken updater on HyperOS: download the newest APK once from
<https://satyanarayanjewellery.github.io/shop/fdroid/repo/> in the browser, tap
the downloaded file and Install (the two outdated `701 kB` copies in Downloads
can be deleted); every later update then works in-app.

The same one-time manual step applies to **v1.1.33–v1.1.35 on Infinix/XOS**
(the two-step regression above): that copy's own updater is the broken thing,
so it cannot be trusted to install the fix by itself. Download
`sj-price-desk-1.1.36.apk` (and/or `sj-price-desk-admin-1.1.36.apk`) once from
<https://satyanarayanjewellery.github.io/shop/fdroid/repo/> in the browser and
tap Install — same signer, so it is an in-place update and saved
rates/alerts (customer) or inventory/bills/audit log/settings (admin) stay
intact. If Play Protect warns, verify the SHA-256 against the repo index and
choose *Install anyway* (see `PLAY_PROTECT_APPEAL.md`). Every later update
then works in-app again.

**Signing-key bootstrap (one time):** the workflow never creates or uploads a
signing key. CI only signs with the four repository secrets below. Create the
key yourself on your own computer, then store it as those secrets. Every later
run signs with the same key, so updates install cleanly. Until the secrets are
set, a publish is refused unless you tick *allow_ephemeral_signing_key*, and
that publish uses a new key: early users must remove/re-add the repo and
reinstall the app once. **Never commit the keystore or passwords to this
repository, and never upload them as workflow artifacts:** this repository is
public and run artifacts can be downloaded by anyone.

### Signing-key bootstrap — exact steps

1. On your computer (not in CI), create the keystore. Pick strong passwords and
   keep them in a password manager:

   ```sh
   keytool -genkeypair -keystore release-keystore.p12 -storetype PKCS12 \
     -alias sjpricedesk -keyalg RSA -keysize 4096 -validity 9125 \
     -dname "CN=Satyanarayan Jewellers, O=Satyanarayan Jewellers, C=IN"
   ```

2. **Back the `.p12` file and its passwords up offline** (password manager +
   encrypted drive). This key *is* your app's identity: lose it and you can
   never ship an in-place update again.
3. In this repository: *Settings → Secrets and variables → Actions → New
   repository secret*, and create all four:

   | Secret | Value |
   | --- | --- |
   | `ANDROID_RELEASE_KEYSTORE_BASE64` | `base64 -w0 release-keystore.p12` (one line, no wrapping) |
   | `ANDROID_RELEASE_KEYSTORE_PASSWORD` | the keystore password you chose |
   | `ANDROID_RELEASE_KEY_ALIAS` | `sjpricedesk` |
   | `ANDROID_RELEASE_KEY_PASSWORD` | the key password you chose (same as the keystore password is fine) |

   On Windows use `certutil -encode` or `base64 -w0` under WSL/Git Bash; the
   value must be a single unbroken line, because the workflow decodes it with
   `base64 -d`. Delete any local copies of the base64 text after pasting it.
4. Re-run *Android (F-Droid)* manually. The run summary and the published
   `index-v1.json` will show the same signer fingerprint as before, which is
   how you confirm the key is now stable.

The publish step **refuses to publish** when the secrets are missing, unless
you deliberately tick *allow_ephemeral_signing_key* when starting the run.
That tick exists only for the very first bootstrap publish; using it on a repo
people already installed from changes the signing identity and forces every
user to uninstall and reinstall.

**If you ever need to start over** (keystore lost), create a new keystore once
and set the four secrets from it — but accept that everyone who installed from
the old key must uninstall and reinstall one final time. Then never change it
again.

**If a key or password was ever uploaded as an artifact:** delete that artifact
(*Actions → run → Artifacts → Delete*, or `gh api -X DELETE
repos/<owner>/<repo>/actions/artifacts/<id>`). Deleting it stops new downloads
but cannot undo one that already happened. If you suspect someone downloaded it,
treat the key as compromised and rotate it (a new keystore plus a one-time
reinstall for users).

Local equivalent without CI: follow the official
*“Setup an F-Droid App Repo”* guide (<https://f-droid.org/docs/Setup_an_F-Droid_App_Repo/>)
with the same keystore.

## GitHub Packages (Maven-compatible APK registry)

GitHub Packages has no native APK registry, so the `Android (F-Droid)`
workflow also publishes both **signed release APKs** to GitHub's
Maven-compatible registry. Each APK is a separate repository-scoped package
using Maven's standard layout, and GitHub automatically links the package to
this repository:

| App | Package coordinates | APK path |
|---|---|---|
| SJ Price Desk | `io.github.satyanarayanjewellery.pricedesk:pricedesk:<version>` | `io/github/satyanarayanjewellery/pricedesk/<version>/pricedesk-<version>.apk` |
| SJ Admin Desk | `io.github.satyanarayanjewellery.pricedesk.admin:admin:<version>` | `io/github/satyanarayanjewellery/pricedesk/admin/<version>/admin-<version>.apk` |

Direct downloads use:

```text
https://maven.pkg.github.com/satyanarayanjewellery/shop/<package path>
```

For example, for `1.1.37`:

```text
https://maven.pkg.github.com/satyanarayanjewellery/shop/io/github/satyanarayanjewellery/pricedesk/1.1.37/pricedesk-1.1.37.apk
https://maven.pkg.github.com/satyanarayanjewellery/shop/io/github/satyanarayanjewellery/pricedesk/admin/1.1.37/admin-1.1.37.apk
```

GitHub requires a token to download Maven packages even though this repository
and its packages are public. Use a personal access token with `read:packages`
(or a `GITHUB_TOKEN` with `packages: read`):

```bash
curl -L \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -o sj-price-desk-1.1.37.apk \
  https://maven.pkg.github.com/satyanarayanjewellery/shop/io/github/satyanarayanjewellery/pricedesk/1.1.37/pricedesk-1.1.37.apk
```

A Maven/Gradle client needs the same authentication and a repository entry
pointing at `https://maven.pkg.github.com/satyanarayanjewellery/shop`. This
channel publishes the signed release APK only: debug builds remain Actions
artifacts/Release test assets, and a throwaway-key bootstrap build is skipped
exactly as it is skipped for GitHub Releases and F-Droid. GitHub Releases,
the own-F-Droid repo, and these packages continue to receive identical signed
release APKs.

## Admin Desk app (SJ Admin Desk)

The shop also ships a **second**, dependency-free wrapper for the private Admin
Desk PWA. It lives in `android/admin/` as the `:admin` Gradle module (package
`io.github.satyanarayanjewellery.pricedesk.admin`) and is published into the
**same** own-F-Droid repo as the customer app — so adding the one repo URL in
the F-Droid app shows both **SJ Price Desk** and **SJ Admin Desk**.

Unlike the customer wrapper, the Admin Desk is **loaded live** from
`https://satyanarayanjewellery.github.io/shop/admin/` on every launch — no
assets are bundled into the APK. Rationale: the Admin Desk changes often, the
PWA's service worker already handles offline use, and the own-repo flow gives
cheap auto-updates for the shell. The WebView is confined to the shop's GitHub
Pages origin, so external links (WhatsApp, maps, dialer, the GitHub token
portal) are handed to their native apps and the wrapper can never act as a
general browser.

The `Android (F-Droid)` workflow (automatic on every version bump merged to `main`) builds, signs and indexes **both** APKs
into `fdroid/repo/`. Submitting to the main F-Droid repo later means opening a
second `New App` request from
`android/fdroid/io.github.satyanarayanjewellery.pricedesk.admin.yml`.

## Route B — main F-Droid repo (the real listing)

1. Merge the Android-wrapper change to `main`; the Release Bot will tag it
   (`v1.1.11` for the first submission). F-Droid auto-updates from those tags
   afterwards (`AutoUpdateMode: Version`, `UpdateCheckMode: Tags`).
2. Add real phone screenshots (see table above) and a changelog entry per
   release at `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`
   (the repo's `+1` version rule already bumps `versionName`/`versionCode` in
   lockstep via `scripts/bump-version.mjs`).
3. Fork [`fdroid/fdroiddata`](https://gitlab.com/fdroid/fdroiddata), copy
   `android/fdroid/io.github.satyanarayanjewellery.pricedesk.yml` to
   `metadata/` there, and replace the `commit:` placeholder with the full
   40-character hash of the tagged commit (`git rev-list -n 1 v1.1.11`).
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
