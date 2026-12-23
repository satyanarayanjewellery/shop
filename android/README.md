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
# -> app/build/outputs/apk/release/app-release-unsigned.apk
```

The release APK is unsigned: F-Droid signs its own builds. To install a test
build on a phone, use the debug variant (`gradle :app:assembleDebug`) or sign
a copy locally with your own key — never commit a keystore to this repo.

CI: `.github/workflows/android.yml` runs the same build on changes to this
folder and uploads the unsigned APK as a workflow artifact.

Store listing text lives in `../fastlane/metadata/android/en-US/`; the draft
F-Droid submission metadata is in `fdroid/`. Real phone screenshots still need
to be captured on a device/emulator and added under
`fastlane/metadata/android/en-US/images/phoneScreenshots/` before submitting.
