# SJ Price Desk — Android wrapper (F-Droid)

A dependency-free Android wrapper around the customer Price Desk PWA. It exists
for free distribution through F-Droid (see [`../docs/FDROID.md`](../docs/FDROID.md));
the PWA itself remains the primary customer channel.

## What it does differently from a browser bookmark

- The customer shell (`index.html`, `legal.html`, `offline.html`,
  `shop-config.js`, icons, chart-history data and catalogue JSON/media) is
  **bundled into the APK** by the `syncWebAssets` Gradle task and served from a
  local `https://sjpricedesk.local` origin — the app works offline on first
  install. The **Admin Desk is never bundled**.
- `shop-config.js`, `catalog/products.json`,
  `catalog/statutory-rates.json` and catalogue media are **network-first**
  against GitHub Pages (mirroring `sw.js`), falling back to the bundled copy,
  so counter updates arrive without an app update.
- Native behaviour the web shell cannot do alone: `tel:`/`mailto:`/WhatsApp/
  maps links open their native apps, downloads go to the Downloads folder via
  `DownloadManager`, videos get fullscreen, and any `/admin/` path is blocked.
- **Zero library dependencies** — framework APIs only. No AndroidX, Google
  Play services, Firebase or analytics. `versionName`/`versionCode` in
  `app/build.gradle` are literal (F-Droid extracts them by regex) and are kept
  in lockstep with `package.json` by `npm run version:bump`.

## Build

Requirements: JDK 17+, Android SDK platform 35 + build-tools 35, Gradle 8.9
(the F-Droid build server provides these; there is no checked-in Gradle
wrapper on purpose — F-Droid invokes the system `gradle`).

```bash
cd android
gradle :app:assembleRelease --no-daemon
# -> app/build/outputs/apk/release/app-release.apk (signed) or app-release-unsigned.apk
```

By default the release APK is unsigned: F-Droid's own builders sign theirs.
When the `ANDROID_RELEASE_KEYSTORE_FILE` / `ANDROID_RELEASE_KEYSTORE_PASSWORD` /
`ANDROID_RELEASE_KEY_ALIAS` / `ANDROID_RELEASE_KEY_PASSWORD` environment
variables point at a keystore, the release build is signed with it instead
(this is how CI publishes the shop's own F-Droid repo — see
[`../docs/FDROID.md`](../docs/FDROID.md); never commit a keystore to this repo).
To install a test build on a phone, use the debug variant
(`gradle :app:assembleDebug`).

CI: `.github/workflows/android.yml` runs the same build on changes to this
folder and uploads the release and debug APKs as workflow artifacts.

Store listing text lives in `../fastlane/metadata/android/en-US/`; the draft
F-Droid submission metadata is in `fdroid/`. Real phone screenshots still need
to be captured on a device/emulator and added under
`fastlane/metadata/android/en-US/images/phoneScreenshots/` before submitting.

## Admin Desk wrapper (`:admin`)

`android/admin/` is a second, dependency-free module that wraps the private
Admin Desk PWA. Unlike this customer wrapper it loads the Admin PWA **live**
from GitHub Pages (no bundled assets) and is published as **SJ Admin Desk**
(package `io.github.satyanarayanjewellery.pricedesk.admin`) into the same
own-F-Droid repo. See `../docs/FDROID.md`.
