# Google Play Protect “Harmful app blocked” — appeal pack

On 2026-12-26, Google Play Protect blocked fresh installs of both shop APKs
downloaded directly from the shop's F-Droid repo with
*“Harmful app blocked / This app may be harmful”* (SJ Admin Desk offered
*“Install anyway”* under *More details*). The owner decided the same day to
**keep the in-app self-updater** (and its permissions) and appeal the verdict
instead of removing the feature.

This file is the complete, ready-to-paste submission pack. The appeal itself
must be filed by the shop owner from the Google account that owns the signing
identity — it cannot be filed from CI or by anyone else, because the form
requires that sign-in and an APK upload.

## Why Play Protect flags these builds (our analysis)

Both Android wrappers are WebViews that can update **themselves**: they
declare

- `android.permission.REQUEST_INSTALL_PACKAGES`, and
- `android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION`

and install downloaded updates through `PackageInstaller` sessions
(including silent `USER_ACTION_NOT_REQUIRED` sessions where Android 14+
eligibility and the device firmware allow them, always with a user-action
retry and a classic-installer fallback). To Play Protect, a sideloaded app
that downloads and installs APKs is the classic “dropper” pattern, so a new
signing certificate with few installs gets a hard *harmful* verdict even
though the behaviour is only ever used on the app's **own** package,
**own** signer, and files whose SHA-256 matches the signed repo index
before any install is attempted (flow detailed below). This is a false
positive, but only Google can lift the verdict for a given file.

## For users installing today (before any appeal result)

Play Protect may warn when installing the APKs from a browser download.
Verify the downloaded file's SHA-256 against the table below (or the
matching entry in `fdroid/repo/index-v1.json`), and only then tap
**More details → Install anyway**. Never use the `*-debug.apk` test builds
for this — they are signed with the throwaway debug key and can never
update a release install.

## Step 1 — Put each APK on VirusTotal

The appeal form asks for the SHA-256 *as uploaded to VirusTotal*, so upload
each blocked file first and copy the real detection result (do not guess a
count) into the appeal text:

| App | Package | File | SHA-256 | Size |
| --- | --- | --- | --- | --- |
| SJ Price Desk | `io.github.satyanarayanjewellery.pricedesk` | `sj-price-desk-1.1.28.apk` | `c676b93abb7cf87ca51d6f1cec59cf665fb862a37d003d6a9b2e103b4c7d5368` | 3,946,962 bytes |
| SJ Admin Desk | `io.github.satyanarayanjewellery.pricedesk.admin` | `sj-price-desk-admin-1.1.28.apk` | `09ce92a48184b50f9f203a679b2f144ddb5a1a321e3f3c4f3a28d83ee4b8ac53` | 705,332 bytes |

Download both from
<https://satyanarayanjewellery.github.io/shop/fdroid/repo/> (the same files
committed under `fdroid/repo/` in this repository) and upload them at
<https://www.virustotal.com/gui/home/upload>. As of writing, the customer
hash is not yet present on VirusTotal (“item not found”), so this upload
step is required, not optional.

Common facts for both appeals:

| Field | Value |
| --- | --- |
| Signing certificate SHA-256 (fingerprint) | `74FBF725353DA75F79480AF7B18BD11917C691A65C08FEFF37A9E151A5CD27C7` |
| Source code | <https://github.com/satyanarayanjewellery/shop> (Apache-2.0, public) |
| Release tag for the files above | `v1.1.28` |
| Build | GitHub Actions `.github/workflows/android.yml` (`assembleRelease`), then indexed by fdroidserver into the shop's own F-Droid repo |
| Dependencies | None — framework APIs only (no AndroidX, no Play services, no ads/analytics/trackers) |

## Step 2 — File one appeal per APK

Form: <https://support.google.com/googleplay/android-developer/contact/protectappeals>

Submit **one appeal per package/APK** (the verdict is per file, and only
one appeal per enforcement action is accepted, so make each one complete):
package name, version, the VirusTotal SHA-256 from step 1, the certificate
fingerprint above, source/build links, and the permission justification
below.

### Permission justification (accurate summary for the form)

`REQUEST_INSTALL_PACKAGES` and `UPDATE_PACKAGES_WITHOUT_USER_ACTION` are
used **only** to update this same package, never to install any other app:

1. The app fetches only its own signed repository index
   (`https://satyanarayanjewellery.github.io/shop/fdroid/repo/index-v1.json`).
2. It considers only a **higher versionCode for its own package**, and only
   when the `signer` in the index equals the installed app's own signing
   certificate (SHA-256 compared in code). A different signer is never
   installed in place; the user is shown a manual reinstall explanation.
3. The APK name must match
   `^sj-price-desk-[0-9]+\.[0-9]+\.[0-9]+\.apk$`
   (Admin Desk: `^sj-price-desk-admin-…\.apk$`), and the download URL is
   constructed only as the shop's own HTTPS repo URL + that validated name,
   into the app's private external files directory.
4. The downloaded file's SHA-256 must equal the index hash (64-hex checked)
   before any installer session is created.
5. Silent sessions are attempted only where Android eligibility and the
   device allow them; refusal falls back to a user-action install session,
   then to the classic system installer intent. Leftover update files the
   app itself downloaded are cleaned up; nothing else is touched.

### Short paste text — SJ Price Desk (fill in the VirusTotal result)

> False-positive review request: SJ Price Desk
> (io.github.satyanarayanjewellery.pricedesk) v1.1.28, SHA-256
> c676b93abb7cf87ca51d6f1cec59cf665fb862a37d003d6a9b2e103b4c7d5368.
> VirusTotal result: <PASTE RESULT>. Signing certificate SHA-256:
> 74FBF725353DA75F79480AF7B18BD11917C691A65C08FEFF37A9E151A5CD27C7.
> Open-source Apache-2.0 app; source and GitHub Actions build at
> github.com/satyanarayanjewellery/shop tag v1.1.28. The app is a WebView
> wrapper for our own jewellery price desk and declares
> REQUEST_INSTALL_PACKAGES and UPDATE_PACKAGES_WITHOUT_USER_ACTION only to
> self-update this same package: it downloads only
> sj-price-desk-<version>.apk from our own HTTPS repo, requires the index
> signer to equal its own certificate and verifies the index SHA-256 before
> installing, and never installs other apps. Please review the
> package/certificate, not only this one file.

### Short paste text — SJ Admin Desk (fill in the VirusTotal result)

> False-positive review request: SJ Admin Desk
> (io.github.satyanarayanjewellery.pricedesk.admin) v1.1.28, SHA-256
> 09ce92a48184b50f9f203a679b2f144ddb5a1a321e3f3c4f3a28d83ee4b8ac53.
> VirusTotal result: <PASTE RESULT>. Signing certificate SHA-256:
> 74FBF725353DA75F79480AF7B18BD11917C691A65C08FEFF37A9E151A5CD27C7.
> Open-source Apache-2.0 app; source and GitHub Actions build at
> github.com/satyanarayanjewellery/shop tag v1.1.28. The app is a WebView
> wrapper for our own shop Admin Desk and declares
> REQUEST_INSTALL_PACKAGES and UPDATE_PACKAGES_WITHOUT_USER_ACTION only to
> self-update this same package: it downloads only
> sj-price-desk-admin-<version>.apk from our own HTTPS repo, requires the
> index signer to equal its own certificate and verifies the index SHA-256
> before installing, and never installs other apps. Please review the
> package/certificate, not only this one file.

## Automation (what runs by itself on every release)

The repeat work for a new version is automated up to the one step that
cannot be automated:

- Every Android publish (`android.yml`, after the F-Droid repo index is
  committed) runs **`.github/scripts/play-protect-appeal.mjs`**, which reads
  the *fresh* `fdroid/repo/index-v1.json` and generates
  `play-protect-appeal-v<version>.txt` with both apps' new hashes, sizes,
  certificate fingerprint, paste-ready form texts, and download links.
  The pack appears in the Actions run **summary** (copy straight from
  there), as the **`play-protect-appeal-pack` artifact** (90 days), and as
  a **Release asset** when that version's Release already exists.
- If the **`VIRUSTOTAL_API_KEY`** repository secret is set (*Settings →
  Secrets and variables → Actions*), the generator also uploads both
  signed APKs to VirusTotal (`POST /api/v3/files`, then polls the
  analysis) and fills the real detection result into the paste texts.
  Get a free key at <https://www.virustotal.com/gui/my-apikey> and store
  only the secret in GitHub — never commit the key. A VirusTotal failure
  never blocks publishing: the pack falls back to the manual-upload
  placeholder with a `::warning::` in the run log.
- **Still manual (by design — Google offers no API and the form needs the
  owner's sign-in):** test-install the new APK first (no warning = do
  nothing), then, only if blocked, sign in to the appeal form and click
  Submit once per app, and click the email verification link if one
  arrives. Everything else — hashes, texts, VirusTotal result — is
  already in the generated pack; nothing needs to be looked up or retyped.

The tables/texts above remain the manual fallback for the 1.1.28 files
and for any run where automation was unavailable.

## Step 3 — What to expect

- Google does not reply to these appeals (“all appeal decisions are
  final”); success is visible only when the *harmful* warning disappears
  on a test install. Allow days to weeks.
- The verdict may be **per file**: a later release has a new hash and can
  be flagged again even if this appeal succeeds. For each new flagged
  release, use that version's auto-generated appeal pack (see
  *Automation* above) — or repeat steps 1–2 manually with the new hash
  from `fdroid/repo/index-v1.json` (package and justification stay the
  same; only version, hash, size and VirusTotal result change).
- Until a verdict lifts, users installing from a browser download should
  follow “For users installing today” above. Installing from the F-Droid
  client's own repo (after removing any old pinned repo and re-adding it
  with the fingerprint above) remains the normal update path.
