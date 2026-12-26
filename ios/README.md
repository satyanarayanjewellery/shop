# SJ Price Desk — iPhone app

A dependency-free WKWebView wrapper around the customer Price Desk PWA —
the iOS counterpart of [`android/`](../android/README.md). It exists so the
shop owner and regular customers can run the desk as a real iPhone app; the
PWA itself remains the primary customer channel, and Android keeps its own
wrapper and F-Droid repo.

## What it does differently from a home-screen bookmark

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
- **Zero dependencies** — UIKit/SwiftUI/WebKit straight from the SDK. No
  SwiftPM packages, no CocoaPods, no analytics, no tracking (see
  `PrivacyInfo.xcprivacy`: no data collected, no tracking domains, no
  required-reason APIs). All network traffic is HTTPS; App Transport
  Security has no exceptions.

## What is deliberately *not* ported from Android

| Android feature | Why it is absent on iOS |
| --- | --- |
| In-app self-updater (downloads the signed APK from the shop's F-Droid repo and installs it) | Apple App Store Review Guideline **2.5.2** forbids an app downloading or installing code, and sideloaded builds change signing identity. iOS updates must arrive via TestFlight / the App Store, or by re-installing from Xcode. |
| Seasonal launcher icon swap | Android switches activity-aliases silently. iOS asks the user with a system alert on **every** icon change — daily prompts — and Apple's HIG treats icon changes as user-initiated. The default icon is shown instead. |
| F-Droid repository publishing | Distribution is TestFlight or the App Store (or a personal-team install for the owner). |

If a silent seasonal icon is ever wanted, the right iOS shape is an explicit
"Choose your icon" setting, not an automatic daily swap.

## Build & run (requires a Mac)

Building and signing an iOS app is only possible on macOS with Xcode: there is
no Linux/Windows toolchain for compiling or signing this project.
CI (`.github/workflows/ios.yml`) builds the Simulator target on every change
to `ios/` to prove the project compiles; it does not produce a signed IPA.

```bash
open ios/SJPriceDesk.xcodeproj
# pick the "SJPriceDesk" scheme and your iPhone / a Simulator, then Product > Run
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
and `CURRENT_PROJECT_VERSION` (CFBundleVersion). It is kept in lockstep with
`package.json` by `npm run version:bump`, using the same build-number scheme
as the Android `versionCode`: `major*10000 + minor*100 + patch`
(v1.1.31 → 10131). Never hand-edit it.

## How it works

| Piece | File | Notes |
| --- | --- | --- |
| Entry point / lifecycle | `SJPriceDeskApp.swift` | SwiftUI `@main`; installs the notification delegate |
| Root view + loading veil + toast | `ContentView.swift` | Branded veil mirrors the Android loading overlay (#070506 / #E5C55B) |
| WKWebView host | `WebView.swift` | Navigation policy, window routing, JS alert/confirm panels, `SJNative` script-message handler |
| Local origin + offline | `LocalSchemeHandler.swift` | `sjpricedesk://local/…`; bundled assets, live-first JSON, offline 404s for `sw.js` and `/admin/` |
| Price-alert notifications | `NotificationBridge.swift` | `UNUserNotificationCenter`; keeps `window.__SJNativePermission` in sync |
| Web asset sync | `scripts/sync-web-assets.sh` | Build phase; copies the PWA shell into the app at build time; fails the build if a required file is missing |
| App identity | `Info.plist`, `PrivacyInfo.xcprivacy`, `Assets.xcassets` | Bundle id `io.github.satyanarayanjewellery.pricedesk`, portrait-only, light-content status bar, launch screen #070506 |

Design decisions, briefly:

- **`sjpricedesk://local` instead of `file://`.** DOM storage and `fetch()`
  from `file://` origins (opaque origin) are unreliable across iOS releases.
  A custom-scheme `WKURLSchemeHandler` gives the app a stable origin with
  working `localStorage`, agreeing with GitHub Pages semantics for the APIs
  the site calls (they already allow any origin by returning `*`). This is
  the same reason Android serves `sjpricedesk.local` over HTTPS instead of
  loading `file:///android_asset/…`.
- **No service worker by design.** WKWebView service workers only run on
  real HTTPS origins; the bundle already provides offline behaviour, and a
  stale worker would fight the live-first rules. `sw.js` is answered with
  404 inside the app.
- **Admin can never open here.** `isAdminPath` cancels any navigation (and
  any new-window request) whose path contains an `admin` segment, on every
  scheme, before any other policy is applied; the Admin Desk is not in the
  bundle, so a 404 is the second line of defence.
- **Updates go through the store.** See the table above.

## Notes & caveats

- The app icon is generated from the 512px `icons/icon-512.png`; the 1024px
  App Store slot is an upscale. Ask the owner for a vector/1024px source if
  the App Store listing needs a sharper master.
- `fonts/` *is* bundled (the styles reference it) — the Android wrapper's
  whitelist omits it and silently falls back to system fonts; the iOS
  whitelist does not repeat that mistake.
- `ENABLE_USER_SCRIPT_SANDBOXING = NO` is set on the target because the
  web-asset sync writes into the built `.app` (it runs after “Copy Bundle
  Resources” and before code signing, so everything it adds is signed).
- The Admin Desk (`admin/`) is intentionally absent; if an iOS Admin wrapper
  is ever wanted, it follows the same pattern Android uses in `android/admin/`
  (load the Admin PWA live from GitHub Pages — never bundle it).
