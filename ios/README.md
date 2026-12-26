# SJ Price Desk & SJ Admin Desk — iPhone apps

Two dependency-free WKWebView wrappers, the iOS counterparts of the two
Android apps in [`android/`](../android/README.md):

| App | Android | iOS project | Serves |
| --- | --- | --- | --- |
| **SJ Price Desk** (customer) | `android/app/` | `SJPriceDesk.xcodeproj` | Bundled copy of the customer PWA; fully offline |
| **SJ Admin Desk** (owner) | `android/admin/` | `SJAdminDesk.xcodeproj` | The Admin PWA, loaded **live** from GitHub Pages |

They exist so the shop and its owner can run the desk as real iPhone apps;
the PWAs themselves remain the primary channels, and Android keeps its own
wrappers and F-Droid repo. The two apps are deliberately separate: installing
one says nothing about the other, and their bundle ids differ
(`io.github.satyanarayanjewellery.pricedesk` vs
`io.github.satyanarayanjewellery.pricedesk.admin`).

## SJ Price Desk (customer)

- The customer shell (`index.html`, `legal.html`, `offline.html`,
  `shop-config.js`, icons, fonts, chart-history data and catalogue JSON/media)
  is **bundled into the app** at build time by `scripts/sync-web-assets.sh`
  and served from a local `sjpricedesk://local/` origin — the app works fully
  offline on first launch, exactly like the Android wrapper. The
  **Admin Desk is never bundled**.
- `shop-config.js`, `catalog/products.json`,
  `catalog/statutory-rates.json` and catalogue media are **network-first**
  against GitHub Pages, falling back to the bundled copy when offline
  (mirrors `sw.js` and the Android wrapper), so counter updates arrive
  without an app update.
- The bundled service worker is answered with 404 (same as Android):
  offline behaviour comes from the bundle itself, and a stale cache would
  fight the live-first rules. The app renders offline via the bundled
  `offline.html` fallback page.
- Native behaviour the web shell cannot do alone: `tel:`/`mailto:`/`sms:`/
  WhatsApp/maps links hand off to the right app, other websites open in
  Safari instead of being trapped in the shell, videos stay inline, and any
  `/admin/` path is blocked with a toast — this customer build can never
  reach the private desk.
- Price-alert notifications go through `UNUserNotificationCenter`, exposed to
  the web app as `window.SJNative` with the **exact same contract** as the
  Android bridge (`permission()`, `requestPermission()`,
  `showPriceAlert(title, body, tag)` and the `sj-native-notify-permission`
  event), so `app.js` works unmodified.

## SJ Admin Desk (owner)

Mirrors `android/admin/` — an owner's tool, not for customers:

- **Loads the Admin PWA live** from
  `https://satyanarayanjewellery.github.io/shop/admin/` on every launch.
  Nothing is bundled (`ios/SJAdminDesk/` contains only the shell), so desk
  changes (billing rules, inventory tools, statutory editors) reach the phone
  without an app release — exactly why the Android admin app loads live too.
- **No offline mode.** WKWebView runs no service workers, and the live desk
  is the product; a failed main-frame load shows the same branded
  "Couldn't reach the showroom" page as the Android wrapper instead of a
  blank screen. For offline Admin use, install the Admin PWA from Safari.
- **Navigation is confined to the shop's own origin** — any `https://satyanarayanjewellery.github.io/shop/…`
  path renders in-app (including `/shop/admin/` — this build is the desk);
  everything else (WhatsApp, maps, the GitHub token portal, dialer links)
  opens in Safari or the right app.
- **No `SJNative` bridge** — the Admin PWA has no notification contract, so
  the admin build wires none (unlike the customer app).
- **No self-updater** — the Android build's APK self-update via DownloadManager
  is intentionally not ported; see the table below.
- **Seasonal icons included** (shared `SeasonalIcon.swift`) — same
  system-confirmation trade-off as the customer app, see below.

## Shared properties (both apps)

- **Zero dependencies** — UIKit/SwiftUI/WebKit straight from the SDK. No
  SwiftPM packages, no CocoaPods, no analytics, no tracking (see each
  `PrivacyInfo.xcprivacy`: no data collected, no tracking domains, no
  required-reason APIs). All network traffic is HTTPS; App Transport
  Security has no exceptions.
- iOS 15.0+, portrait iPhone only (`TARGETED_DEVICE_FAMILY = 1`).
- Same app icon, launch screen and **seasonal icon calendar** as Android
  (the Android app and admin app use identical icons; iOS follows suit).

## The in-app update check (two steps, nothing self-installs)

Both apps include a shared two-step update check (`Shared/UpdateCheck.swift`,
compiled into each target from one file):

1. **On launch** the app fetches a version marker the shop already publishes
   on GitHub Pages — `package.json`, kept in lockstep with the app version by
   `npm run version:bump` — and compares it with the app's own
   `CFBundleShortVersionString` (numeric, lexicographic; "1.1.33" beats
   "1.1.33"). A cache-busting query keeps the CDN from replying stale.
2. **If the shop is ahead**, a one-tap gold banner appears over the web view:
   *"Update available · v1.1.33 — tap to update."* Tapping it opens
   `UpdateCheck.updateURL` — today the repository's Releases page,
   `https://github.com/satyanarayanjewellery/shop/releases/latest`; once
   TestFlight / App Store distribution exists, change that one line to the
   TestFlight public link (or the App Store URL) and the banner hands the
   user straight to the store's own Update button. iOS performs the actual
   installation.

Design rules: it runs **once per launch**; network or parse failure is
**silent** (never nags); dismissing the banner (✕) silences it until the next
launch; it downloads **no** code and executes **no** network payload — tap,
meet the system installer, done. This is the closest legal iOS equivalent of
Android's in-app updater — Apple App Store Review Guideline **2.5.2** still
forbids the app installing anything itself. If the banner never appears
because the app is old, the fix is the same as the disease: rebuild and
re-install from Xcode (or ship via TestFlight).

## What is deliberately *not* ported from Android

| Android feature | Why it is absent on iOS |
| --- | --- |
| In-app self-updater (downloads the signed APK from the shop's F-Droid repo and installs it) | Apple App Store Review Guideline **2.5.2** forbids an app downloading or installing code, and sideloaded builds change signing identity. In its place both iPhone apps carry a two-step *update check* (see above): a banner that opens the update destination — TestFlight / the App Store, or today the Releases page. |
| F-Droid repository publishing | Distribution is TestFlight or the App Store (or a personal-team install for the owner). |

## Seasonal icons (ported from Android — with the iOS trade-off)

Both apps wear the same festival wardrobe as the Android wrappers, driven by
the same calendar (the Android wrapper's `seasonKeyFor`; the web ornament that used to mirror it was dropped in v1.1.32):

| Month | Icon |
| --- | --- |
| December (and Jan 1–6) | `AppIcon-Santa` |
| January 7 onwards | `AppIcon-NewYear` |
| March | `AppIcon-Holi` |
| April | `AppIcon-Utkal` |
| June | `AppIcon-Raja` |
| August | `AppIcon-Tricolour` |
| October & November | `AppIcon-Diya` |
| anything else | the default asset-catalog icon |

How it works: `Shared/SeasonalIcon.swift` (one file compiled into both
apps) computes today's season in the Gregorian calendar and calls
`setAlternateIconName` whenever the desired icon differs from the current
one. The seven alternate icons live in `Shared/SeasonalIcons/` (full-bleed
1024×1024, composited from the Android master cutouts on the brand
`#070506`) and are declared once per app under `CFBundleIcons →
CFBundleAlternateIcons` in each `Info.plist`.

**The iOS trade-off, honestly:** unlike Android's silent activity-alias
switch, iOS shows a **system confirmation alert** on **every** icon change
("You have changed the icon for …") and no app can suppress it. The alert
fires only when the icon actually transitions — roughly seven times a
year — but if that ever feels noisy, the honest fix is an explicit
"choose your icon" setting wired to the same alternates, not a daily
auto-swap. If the alert ever goes unanswered the app keeps working; the
icon just changes whenever the next launch confirms.


## Build & run (requires a Mac)

Building and signing an iOS app is only possible on macOS with Xcode: there is
no Linux/Windows toolchain for compiling or signing these projects.
CI (`.github/workflows/ios.yml`) builds both Simulator targets on every change
to `ios/` to prove the projects compile; it does not produce signed IPAs.

```bash
open ios/SJPriceDesk.xcodeproj   # customer app, scheme "SJPriceDesk"
open ios/SJAdminDesk.xcodeproj   # owner app,   scheme "SJAdminDesk"
# pick the iPhone / a Simulator, then Product > Run
```

Command line (what CI runs):

```bash
xcodebuild \
  -project ios/SJPriceDesk.xcodeproj \
  -scheme SJPriceDesk \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build

xcodebuild \
  -project ios/SJAdminDesk.xcodeproj \
  -scheme SJAdminDesk \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build
```

Build requirements: Xcode 15+ (developed against Xcode 16), iOS 15.0 or later
on device (iPhone only, `TARGETED_DEVICE_FAMILY = 1`).

## Installing on the owner's iPhone

1. **Free (personal use, refreshes weekly):** a free Apple ID works with
   Xcode via a *Personal Team* (iOS 16+: Xcode Settings → Accounts → add
   Apple ID). Plug the iPhone in, select it as the destination, Product →
   Run. The app expires after 7 days and is re-installed the same way.
2. **Recommended (the whole counter team):** the Apple Developer Program
   ($99/year). Archive in Xcode (Product → Archive) and distribute via
   **TestFlight** (up to 10,000 testers, 90-day builds) or the **App
   Store**. Updates then land over the air like any other app.
3. **Free, no Mac for re-signing:** AltStore / Sideloadly (acts as a local
   signing service with a free Apple ID) — same 7-day cycle.

CI publishing to TestFlight is possible later with an App Store Connect API
key stored as repo secrets; it is intentionally not wired up yet.

## Versioning

`ios/Version.xcconfig` holds `MARKETING_VERSION` (CFBundleShortVersionString)
and `CURRENT_PROJECT_VERSION` (CFBundleVersion) and is shared by **both**
projects. It is kept in lockstep with `package.json` by
`npm run version:bump`, using the same build-number scheme as the Android
`versionCode`: `major*10000 + minor*100 + patch` (v1.1.33 → 10133).
Never hand-edit it.

## How it works

Customer app (`SJPriceDesk.xcodeproj`):

| Piece | File | Notes |
| --- | --- | --- |
| Entry point / lifecycle | `SJPriceDesk/SJPriceDeskApp.swift` | SwiftUI `@main`; installs the notification delegate |
| Root view + loading veil + toast | `SJPriceDesk/ContentView.swift` | Branded veil mirrors the Android loading overlay (#070506 / #E5C55B) |
| WKWebView host | `SJPriceDesk/WebView.swift` | Navigation policy, window routing, JS alert/confirm panels, `SJNative` script-message handler |
| Local origin + offline | `SJPriceDesk/LocalSchemeHandler.swift` | `sjpricedesk://local/…`; bundled assets, live-first JSON, offline 404s for `sw.js` and `/admin/` |
| Price-alert notifications | `SJPriceDesk/NotificationBridge.swift` | `UNUserNotificationCenter`; keeps `window.__SJNativePermission` in sync |
| In-app update check | `Shared/UpdateCheck.swift` | One file compiled into both apps; fetches the published `package.json`, shows a one-tap banner, opens `updateURL` |
| Seasonal icons | `Shared/SeasonalIcon.swift`, `Shared/SeasonalIcons/` | One calendar for both apps; `setAlternateIconName`, iOS system alert on each change |
| Web asset sync | `scripts/sync-web-assets.sh` | Build phase; copies the PWA shell into the app at build time; fails the build if a required file is missing |
| App identity | `SJPriceDesk/Info.plist`, `PrivacyInfo.xcprivacy`, `Assets.xcassets` | Bundle id `io.github.satyanarayanjewellery.pricedesk`, portrait-only, light-content status bar, launch screen #070506 |

Admin app (`SJAdminDesk.xcodeproj`):

| Piece | File | Notes |
| --- | --- | --- |
| Entry point | `SJAdminDesk/SJAdminDeskApp.swift` | SwiftUI `@main`; nothing to install |
| Root view + loading veil | `SJAdminDesk/AdminContentView.swift` | Same branded veil as the admin Android loading overlay |
| WKWebView host | `SJAdminDesk/AdminWebView.swift` | Loads the live desk, confines navigation to `satyanarayanjewellery.github.io/shop/…`, opens everything else externally, branded "couldn't reach" page on failure |
| In-app update check | `Shared/UpdateCheck.swift` | Same shared Swift file as the customer app |
| App identity | `SJAdminDesk/Info.plist`, `PrivacyInfo.xcprivacy`, `Assets.xcassets` | Bundle id `io.github.satyanarayanjewellery.pricedesk.admin`, portrait-only, launch screen #070506 |

Design decisions, briefly:

- **`sjpricedesk://local` instead of `file://`** (customer app). DOM storage
  and `fetch()` from `file://` origins (opaque origin) are unreliable across
  iOS releases. A custom-scheme `WKURLSchemeHandler` gives the app a stable
  origin with working `localStorage`, agreeing with GitHub Pages semantics
  for the APIs the site calls (they already allow any origin by returning
  `*`). This is the same reason Android serves `sjpricedesk.local` over HTTPS
  instead of loading `file:///android_asset/…`.
- **No service worker by design** (customer app). WKWebView service workers
  only run on real HTTPS origins; the bundle already provides offline
  behaviour, and a stale worker would fight the live-first rules. `sw.js` is
  answered with 404 inside the app.
- **Admin can never open in the customer app.** `isAdminPath` cancels any
  navigation (and any new-window request) whose path contains an `admin`
  segment, on every scheme, before any other policy is applied; the Admin
  Desk is not in the bundle, so a 404 is the second line of defence.
- **The admin app loads live, by design.** The desk changes weekly; the
  Android admin wrapper set the precedent this mirrors. It renders the same
  connection-error page as Android when the showroom cannot be reached.
- **Updates go through the store.** See the table above.

## Notes & caveats

- The app icon is generated from the 512px `icons/icon-512.png`; the 1024px
  App Store slot is an upscale. Ask the owner for a vector/1024px source if
  the App Store listing needs a sharper master.
- `fonts/` *is* bundled in the customer app (the styles reference it) — the
  Android wrapper's whitelist omits it and silently falls back to system
  fonts; the iOS whitelist does not repeat that mistake.
- `ENABLE_USER_SCRIPT_SANDBOXING = NO` is set on the customer target because
  the web-asset sync writes into the built `.app` (it runs after “Copy Bundle
  Resources” and before code signing, so everything it adds is signed). The
  admin target has no script phases and does not need the exception.
- The Admin Desk (`admin/`) is never in the customer bundle. The admin app
  reaches the desk over the network, like mobile Safari does.
