import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  buildAppealPack,
  formatVirusTotalResult,
  uploadAndScanVirusTotal
} from '../.github/scripts/play-protect-appeal.mjs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const APP_ID = 'io.github.satyanarayanjewellery.pricedesk';

const gradle = read('android/app/build.gradle');
const manifest = read('android/app/src/main/AndroidManifest.xml');
const activity = read(
  'android/app/src/main/java/io/github/satyanarayanjewellery/pricedesk/MainActivity.java'
);
const adminId = `${APP_ID}.admin`;
const adminGradle = read('android/admin/build.gradle');
const adminManifest = read('android/admin/src/main/AndroidManifest.xml');
const adminActivity = read(
  'android/admin/src/main/java/io/github/satyanarayanjewellery/pricedesk/admin/MainActivity.java'
);
const customerProvider = read(
  'android/app/src/main/java/io/github/satyanarayanjewellery/pricedesk/UpdateApkProvider.java'
);
const adminProvider = read(
  'android/admin/src/main/java/io/github/satyanarayanjewellery/pricedesk/admin/UpdateApkProvider.java'
);
const adminFdroidYml = read(`android/fdroid/${adminId}.yml`);
const fdroidYml = read(`android/fdroid/${APP_ID}.yml`);
const androidVersionCode = (v) => {
  const [major, minor, patch] = v.split('.').map(Number);
  return major * 10000 + minor * 100 + patch;
};
const javaMethod = (source, signature) => {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing ${signature}`);
  const open = source.indexOf('{', start);
  assert.ok(open >= 0, `missing body for ${signature}`);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  assert.fail(`unclosed ${signature}`);
};

test('android wrapper version stays in lockstep with package.json', () => {
  assert.match(gradle, new RegExp(`versionName "${pkg.version}"`));
  assert.match(gradle, new RegExp(`versionCode ${androidVersionCode(pkg.version)}\\b`));
  assert.match(gradle, new RegExp(`applicationId '${APP_ID}'`));
  assert.match(gradle, new RegExp(`namespace '${APP_ID}'`));
});

test('Admin Desk asks for install permission once and resumes only a requested update', () => {
  assert.match(adminGradle, new RegExp(`applicationId '${adminId}'`));
  assert.match(adminGradle, new RegExp(`versionCode ${androidVersionCode(pkg.version)}\\b`));
  assert.match(adminGradle, new RegExp(`versionName "${pkg.version}"`));
  assert.match(adminFdroidYml, new RegExp(`versionName: ${pkg.version.replaceAll('.', '\\.')}`));
  assert.match(adminFdroidYml, new RegExp(`versionCode: ${androidVersionCode(pkg.version)}\\b`));
  assert.match(adminManifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  const onResume = adminActivity.split('protected void onResume() {')[1].split('protected void onDestroy() {')[0];
  assert.match(onResume, /webView\.onResume\(\);/);
  assert.match(onResume, /checkForUpdate\(\);\s*resumeRequestedUpdate\(\);/);
  assert.match(onResume, /maybeShowInstallPermissionOnboarding\(\);/);
  assert.match(adminActivity, /if \(prefs\.getBoolean\(PREF_ONBOARDING_SEEN, false\)\) return;/);
  assert.match(adminActivity, /putBoolean\(PREF_ONBOARDING_SEEN, true\)/);
  assert.match(adminActivity, /Build\.VERSION\.SDK_INT < 26 \|\| getPackageManager\(\)\.canRequestPackageInstalls\(\)/);
  assert.match(adminActivity, /showInstallPermissionDialog\(null, true\)/);
  assert.match(adminActivity, /Settings\.ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(adminActivity, /setPositiveButton\("Enable"/);
  assert.match(adminActivity, /setNegativeButton\(onboarding \? "Not now" : "Later"/);
  assert.match(adminActivity, /putString\(PREF_REQUESTED_VERSION, versionName\)/);
  assert.match(adminActivity, /requested\.equals\(prefs\.getString\(PREF_BLOCK_VERSION, ""\)\)/);
  assert.match(adminActivity, /prefs\.getBoolean\(PREF_BLOCK_SAME_SIGNER, false\)/);
  assert.match(adminActivity, /startUpdateDownload\(prefs\.getString\(PREF_BLOCK_APK, ""\),\s*prefs\.getString\(PREF_BLOCK_HASH, ""\), requested\)/);
  const check = adminActivity.split('private void checkForUpdate() {')[1].split('private static JSONObject parseLatestUpdate')[0];
  assert.doesNotMatch(check, /startUpdateDownload\(/);
  assert.match(check, /showUpdateGate\(versionName, apkName, hash, sameSigner, code\)/);
});

test('Admin Desk downloads and verifies updates before handing them to Android without extra app prompts', () => {
  assert.match(adminManifest, /android\.permission\.UPDATE_PACKAGES_WITHOUT_USER_ACTION/);
  assert.match(adminActivity, /action\.setText\(sameSigner \? "Update" : "Open F-Droid repo"\)/);
  assert.match(adminActivity, /startUpdateDownload\(apkName, hash, versionName\)/);
  assert.match(adminActivity, /signer\.equalsIgnoreCase\(ownSigner\)/);
  const start = adminActivity.split('private void startUpdateDownload(')[1].split('private static final String ACTION_INSTALL_STATUS')[0];
  assert.match(start, /req\.setDestinationInExternalFilesDir\(this, Environment\.DIRECTORY_DOWNLOADS, apkName\)/);
  assert.doesNotMatch(start, /setDestinationInExternalPublicDir/);
  assert.match(adminActivity, /handleDownloadComplete\(intent\.getLongExtra\(DownloadManager\.EXTRA_DOWNLOAD_ID, -1L\)\)/);
  assert.match(adminActivity, /handleDownloadComplete\(existingId\)/);
  assert.match(adminActivity, /final Uri uri = downloadedUri;/);
  assert.match(adminActivity, /Uri verifiedUri = stageVerifiedUpdate\(uri, expected, verifiedName\)/);
  assert.match(adminActivity, /expected\.equalsIgnoreCase\(hash\.toString\(\)\)/);
  assert.match(adminActivity, /if \(verifiedUri != null\) \{\s*installApk\(verifiedUri\);/);
  assert.match(adminActivity, /getPackageInstaller\(\)/);
  assert.match(adminActivity, /params\.setAppPackageName\(getPackageName\(\)\)/);
  assert.match(adminActivity, /params\.setRequireUserAction\(installRequestedSilent/);
  assert.match(adminActivity, /PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED/);
  assert.match(adminActivity, /PackageInstaller\.SessionParams\.USER_ACTION_REQUIRED/);
  assert.match(adminActivity, /session\.commit\(statusPending\.getIntentSender\(\)\)/);
  assert.match(adminActivity, /PackageInstaller\.STATUS_PENDING_USER_ACTION/);
  assert.match(adminActivity, /startActivity\(confirm\)/);
  assert.match(adminActivity, /verificationInProgress \|\| installSessionInProgress/);
  assert.match(adminActivity, /failUpdate\("Update download failed\. Tap Update to try again\."\)/);
});

test('Admin Desk cleans only its own update APKs and keeps normal Downloads unchanged', () => {
  assert.match(adminActivity, /cleanupOwnedUpdateDownloads\(getSharedPreferences\(UPDATE_PREFS, MODE_PRIVATE\)\s*\.getLong\(PREF_PENDING_ID, -1L\)\)/);
  assert.match(adminActivity, /cleanupOwnedUpdateDownloads\(-1L\)/);
  assert.match(adminActivity, /if \(id == keepId\) continue;/);
  assert.match(adminActivity, /title\.startsWith\("SJ Admin Desk "\)/);
  assert.match(adminActivity, /uri\.startsWith\(UPDATE_REPO_URL\)/);
  assert.match(adminActivity, /uri\.substring\(UPDATE_REPO_URL\.length\(\)\)\.matches\(UPDATE_APK_PATTERN\)/);
  assert.match(adminActivity, /dm\.remove\(ids\)/);
  assert.match(adminActivity, /file\.isFile\(\) && file\.getName\(\)\.matches\(UPDATE_APK_FILE_PATTERN\)/);
  const javaPattern = (name) => {
    const match = adminActivity.match(new RegExp(`String ${name} =\\s*"([^"]+)"`));
    assert.ok(match, `${name} must exist`);
    return new RegExp(match[1].replaceAll('\\\\', '\\'));
  };
  const official = javaPattern('UPDATE_APK_PATTERN');
  const privateFile = javaPattern('UPDATE_APK_FILE_PATTERN');
  assert.ok(official.test('sj-price-desk-admin-1.1.27.apk'));
  assert.ok(privateFile.test('sj-price-desk-admin-1.1.27.apk'));
  assert.ok(privateFile.test('sj-price-desk-admin-1.1.27-1.apk'));
  assert.ok(privateFile.test('sj-price-desk-admin-1.1.27 (1).apk'));
  for (const unrelated of ['sj-price-desk-1.1.27.apk', 'notes.txt', 'sj-price-desk-admin-1.1.27.apk.bak']) {
    assert.equal(official.test(unrelated), false);
    assert.equal(privateFile.test(unrelated), false);
  }
  assert.doesNotMatch(adminActivity, /getExternalStoragePublicDirectory|MediaStore\.createDeleteRequest|MANAGE_EXTERNAL_STORAGE/);
  const shellDownloads = adminActivity.split('private class ShellDownloadListener')[1];
  assert.match(shellDownloads, /request\.setDestinationInExternalPublicDir\(Environment\.DIRECTORY_DOWNLOADS, fileName\)/);
});

test('customer app asks for install permission once and resumes only a requested update', () => {
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android\.permission\.UPDATE_PACKAGES_WITHOUT_USER_ACTION/);
  const onResume = activity.split('protected void onResume() {')[1].split('protected void onDestroy() {')[0];
  assert.match(onResume, /webView\.onResume\(\);/);
  assert.match(onResume, /checkForUpdate\(\);\s*resumeRequestedUpdate\(\);/);
  assert.match(onResume, /maybeShowInstallPermissionOnboarding\(\);/);
  assert.match(activity, /if \(prefs\.getBoolean\(PREF_ONBOARDING_SEEN, false\)\) return;/);
  assert.match(activity, /putBoolean\(PREF_ONBOARDING_SEEN, true\)/);
  assert.match(activity, /Build\.VERSION\.SDK_INT < 26 \|\| getPackageManager\(\)\.canRequestPackageInstalls\(\)/);
  assert.match(activity, /showInstallPermissionDialog\(null, true\)/);
  assert.match(activity, /Settings\.ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(activity, /setPositiveButton\("Enable"/);
  assert.match(activity, /setNegativeButton\(onboarding \? "Not now" : "Later"/);
  assert.match(activity, /putString\(PREF_REQUESTED_VERSION, versionName\)/);
  assert.match(activity, /requested\.equals\(prefs\.getString\(PREF_BLOCK_VERSION, ""\)\)/);
  assert.match(activity, /prefs\.getBoolean\(PREF_BLOCK_SAME_SIGNER, false\)/);
  assert.match(activity, /startUpdateDownload\(prefs\.getString\(PREF_BLOCK_APK, ""\),\s*prefs\.getString\(PREF_BLOCK_HASH, ""\), requested\)/);
  const check = activity.split('private void checkForUpdate() {')[1].split('private static JSONObject parseLatestUpdate')[0];
  assert.doesNotMatch(check, /startUpdateDownload\(/);
  assert.match(check, /showUpdateGate\(versionName, apkName, hash, sameSigner, code\)/);
});

test('customer app privately downloads, verifies and cleans only its own updates', () => {
  assert.match(activity, /action\.setText\(sameSigner \? "Update" : "Open F-Droid repo"\)/);
  assert.match(activity, /startUpdateDownload\(apkName, hash, versionName\)/);
  assert.match(activity, /signer\.equalsIgnoreCase\(ownSigner\)/);
  const start = activity.split('private void startUpdateDownload(')[1].split('private static final String ACTION_INSTALL_STATUS')[0];
  assert.match(start, /req\.setDestinationInExternalFilesDir\(this, Environment\.DIRECTORY_DOWNLOADS, apkName\)/);
  assert.doesNotMatch(start, /setDestinationInExternalPublicDir/);
  assert.match(activity, /handleDownloadComplete\(intent\.getLongExtra\(DownloadManager\.EXTRA_DOWNLOAD_ID, -1L\)\)/);
  assert.match(activity, /handleDownloadComplete\(existingId\)/);
  assert.match(activity, /final Uri uri = downloadedUri;/);
  assert.match(activity, /Uri verifiedUri = stageVerifiedUpdate\(uri, expected, verifiedName\)/);
  assert.match(activity, /expected\.equalsIgnoreCase\(hash\.toString\(\)\)/);
  assert.match(activity, /if \(verifiedUri != null\) \{\s*installApk\(verifiedUri\);/);
  assert.match(activity, /getPackageInstaller\(\)/);
  assert.match(activity, /params\.setRequireUserAction\(installRequestedSilent/);
  assert.match(activity, /PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED/);
  assert.match(activity, /PackageInstaller\.SessionParams\.USER_ACTION_REQUIRED/);
  assert.match(activity, /session\.commit\(statusPending\.getIntentSender\(\)\)/);
  assert.match(activity, /PackageInstaller\.STATUS_PENDING_USER_ACTION/);
  assert.match(activity, /startActivity\(confirm\)/);
  assert.match(activity, /cleanupOwnedUpdateDownloads\(-1L\)/);
  assert.match(activity, /if \(id == keepId\) continue;/);
  assert.match(activity, /title\.startsWith\("SJ Price Desk "\)/);
  assert.match(activity, /uri\.startsWith\(UPDATE_REPO_URL\)/);
  assert.match(activity, /uri\.substring\(UPDATE_REPO_URL\.length\(\)\)\.matches\(UPDATE_APK_PATTERN\)/);
  assert.match(activity, /dm\.remove\(ids\)/);
  assert.match(activity, /file\.isFile\(\) && file\.getName\(\)\.matches\(UPDATE_APK_FILE_PATTERN\)/);
  const javaPattern = (name) => {
    const match = activity.match(new RegExp(`String ${name} =\\s*"([^"]+)"`));
    assert.ok(match, `${name} must exist`);
    return new RegExp(match[1].replaceAll('\\\\', '\\'));
  };
  const official = javaPattern('UPDATE_APK_PATTERN');
  const privateFile = javaPattern('UPDATE_APK_FILE_PATTERN');
  assert.ok(official.test('sj-price-desk-1.1.27.apk'));
  assert.ok(privateFile.test('sj-price-desk-1.1.27.apk'));
  assert.ok(privateFile.test('sj-price-desk-1.1.27-1.apk'));
  for (const unrelated of ['sj-price-desk-admin-1.1.27.apk', 'notes.txt', 'sj-price-desk-1.1.27.apk.bak']) {
    assert.equal(official.test(unrelated), false);
    assert.equal(privateFile.test(unrelated), false);
  }
  assert.doesNotMatch(activity, /getExternalStoragePublicDirectory|MediaStore\.createDeleteRequest|MANAGE_EXTERNAL_STORAGE/);
  const shellDownloads = activity.split('private class ShellDownloadListener')[1];
  assert.match(shellDownloads, /request\.setDestinationInExternalPublicDir\(Environment\.DIRECTORY_DOWNLOADS, fileName\)/);
});

test('Android updates never depend on a silent session: OEM refusal retries with user action', () => {
  // A silent session must never be the only path: every device tries one
  // first (no device-family pre-skip - where Android's silent self-update
  // conditions are met it installs with no second confirmation tap), and
  // any system/OEM refusal (including Xiaomi/HyperOS INSTALL_FAILED_ABORTED)
  // retries once with user action, with the classic installer intent last.
  for (const [label, source] of [['admin', adminActivity], ['customer', activity]]) {
    assert.match(source, /installDownloadedApk\(uri, true\)/, label);
    assert.doesNotMatch(source, /isXiaomiFamilyDevice/, label);
    assert.match(source, /USER_ACTION_NOT_REQUIRED/, label);
    assert.match(source, /USER_ACTION_REQUIRED/, label);
    assert.match(source, /installRequestedSilent = allowSilentInstall\s*&& Build\.VERSION\.SDK_INT >= 31 && canInstallUpdates\(\)/, label);
    assert.match(source, /getParcelableExtra\(Intent\.EXTRA_INTENT, Intent\.class\)/, label);
    assert.match(source, /finishClassicInstallerLaunch\(\)/, label);
    assert.match(source, /installerUriFor\(uri\)/, label);
    assert.match(source, /getPackageName\(\) \+ "\.updateapk"/, label);
    assert.match(source, /installRetriedWithUserAction = true;/, label);
    assert.match(source, /installDownloadedApk\(pendingInstallUri, false\)/, label);
    assert.match(source, /PackageInstaller\.EXTRA_STATUS_MESSAGE/, label);
    assert.match(source, /installFailureMessage\(statusMessage\)/, label);
    assert.match(source, /openSystemInstaller\(pendingInstallUri\)/, label);
    assert.match(source, /openSystemInstaller\(uri\)/, label);
    assert.match(source, /Intent\.FLAG_GRANT_READ_URI_PERMISSION/, label);
    assert.match(source, /resolveDownloadedUri\(dm, id\)/, label);
    assert.match(source, /DownloadManager\.COLUMN_LOCAL_URI/, label);
    assert.match(source, /putString\(PREF_PENDING_APK, apkName\)/, label);
    const downloadRegistration = source
      .split('private void registerDownloadReceiver() {')[1]
      .split('private void handleDownloadComplete')[0];
    assert.match(downloadRegistration, /ACTION_DOWNLOAD_COMPLETE/, label);
    assert.doesNotMatch(downloadRegistration, /RECEIVER_EXPORTED/, label);

    // The Android confirmation can finish without sending a result (Back or
    // OEM cancellation). It must not leave the gate disabled or reopen on a
    // duplicate broadcast; a manual retry must start a fresh, allowed attempt.
    const receiver = javaMethod(source, 'private void registerInstallReceiver()');
    assert.match(receiver, /sessionId < 0 \|\| sessionId != activeInstallSessionId/, label);
    assert.match(receiver, /if \(wasInstallerPrompted\(\)\) return;/, label);
    assert.match(receiver, /startActivity\(confirm\);\s*launched = true;/, label);
    assert.match(receiver, /if \(launched\) \{\s*markInstallerPrompted\(\);[\s\S]*?installSessionInProgress = false;\s*resetUpdateGate\(\);/, label);
    assert.doesNotMatch(receiver, /markInstallerPrompted\(\);\s*confirm\.addFlags/, label);
    // A cancelled or failed install (STATUS_FAILURE_ABORTED) after the user
    // already saw Android's Install screen must be handled by the
    // wasInstallerPrompted branch — never by the silent-refusal retry, which
    // would reopen the installer and loop (reopen → cancel → reopen), surfacing
    // as "keeps stopping". So wasInstallerPrompted is checked FIRST.
    assert.match(receiver, /if \(wasInstallerPrompted\(\)\) \{[\s\S]*?resetUpdateGate\(\);[\s\S]*?STATUS_FAILURE_ABORTED/, label);
    assert.match(receiver, /else if \(installRequestedSilent && !installRetriedWithUserAction[\s\S]*?installDownloadedApk\(pendingInstallUri, false\)/, label);
    const retry = javaMethod(source, 'private void retryGateUpdate(');
    assert.match(retry, /abandonSession\(activeInstallSessionId\)/, label);
    assert.match(retry, /installSessionInProgress = false;/, label);
    assert.match(retry, /remove\(PREF_PROMPTED_VERSION\)/, label);
    assert.match(retry, /startUpdateDownload\(apkName, hash, versionName\)/, label);
    const download = javaMethod(source, 'private void handleDownloadComplete(');
    assert.match(download, /pendingVersion\.equals\(prefs\.getString\(PREF_PROMPTED_VERSION, ""\)\)\) return;/, label);
    assert.match(download, /scheduleDownloadPoll\(\);/, label);
    assert.match(source, /handleDownloadComplete\(id\);[\s\S]*?scheduleDownloadPoll\(\);/, label);
    assert.match(source, /mainHandler\.postDelayed\(downloadPoll, DOWNLOAD_POLL_INTERVAL_MS\)/, label);
    assert.match(source, /mainHandler\.removeCallbacks\(downloadPoll\)/, label);
  }
  assert.match(activity, /ACTION_INSTALL_STATUS = "io\.github\.satyanarayanjewellery\.pricedesk\.INSTALL_STATUS"/);
  assert.match(adminActivity, /ACTION_INSTALL_STATUS = "io\.github\.satyanarayanjewellery\.pricedesk\.admin\.INSTALL_STATUS"/);
});

test('classic installer fallback serves the verified APK as content:// through a private provider', () => {
  // A file:// install intent throws FileUriExposedException on Android 7+ and
  // was swallowed as "download finished, nothing happens" on firmwares whose
  // DownloadManager returns a file path instead of a content Uri
  // (Infinix/XOS reported, both apps). The fallback must hand the installer a
  // granted content:// Uri from a provider that serves only this app's own
  // private update downloads, read-only.
  for (const [label, source, provider, providerManifest, authority] of [
    ['customer', activity, customerProvider, manifest, `${APP_ID}.updateapk`],
    ['admin', adminActivity, adminProvider, adminManifest, `${adminId}.updateapk`]
  ]) {
    assert.match(provider, /extends ContentProvider/, label);
    assert.match(provider, /getExternalFilesDir\(Environment\.DIRECTORY_DOWNLOADS\)/, label);
    assert.match(provider, /ParcelFileDescriptor\.MODE_READ_ONLY/, label);
    assert.doesNotMatch(provider, /MODE_READ_WRITE|MODE_CREATE|getExternalStoragePublicDirectory/, label);
    const declaration = providerManifest.split('<provider')[1].split('/>')[0];
    assert.match(declaration, new RegExp(`android:authorities="${authority.replaceAll('.', '\\.')}"`), label);
    assert.match(declaration, /android:exported="false"/, label);
    assert.match(declaration, /android:grantUriPermissions="true"/, label);
    assert.match(source, /"\.updateapk"/, label);
    assert.match(provider, /getCacheDir\(\), "update-apk"/, label);
    assert.match(provider, /parts\.size\(\) == 2 && "cache"\.equals\(parts\.get\(0\)\)/, label);
    assert.match(provider, /name\.matches\(APK_NAME_PATTERN\)/, label);

    // Hash and copy in one read: an OEM's DownloadManager Uri need not grant
    // access to Android's installer, and the fallback must only expose bytes
    // that matched the index, never an unverified or public download.
    const stage = javaMethod(source, 'private Uri stageVerifiedUpdate(');
    assert.match(stage, /new File\(getCacheDir\(\), UPDATE_CACHE_DIR\)/, label);
    assert.match(stage, /File\.createTempFile\("update-", "\.tmp", dir\)/, label);
    assert.match(stage, /md\.update\(buf, 0, n\);\s*out\.write\(buf, 0, n\);/, label);
    assert.match(stage, /if \(!expected\.equalsIgnoreCase\(hash\.toString\(\)\)\) return null;/, label);
    assert.match(stage, /if \(!temp\.renameTo\(target\)\)/, label);
    assert.match(stage, /appendPath\("cache"\)\.appendPath\(apkName\)/, label);
    assert.match(stage, /finally \{\s*temp\.delete\(\);/, label);
    const session = javaMethod(source, 'private void installDownloadedApk(');
    assert.match(session, /activeInstallSessionId = sessionId;/, label);
    assert.match(session, /putExtra\(EXTRA_UPDATE_SESSION_ID, sessionId\)/, label);
    assert.match(session, /getContentResolver\(\)\.openInputStream\(uri\)/, label);
    const fallback = javaMethod(source, 'private boolean openSystemInstaller(');
    assert.match(fallback, /setClipData\(ClipData\.newRawUri\("Update APK", installerUri\)\)/, label);
    assert.match(fallback, /Intent\.FLAG_GRANT_READ_URI_PERMISSION/, label);
  }
});

test('update gate starts the install itself: at most one tap, none where Android is silent', () => {
  // The owner's complaint was "still taking two steps": the in-app Update press
  // plus Android's Install screen. The gate now starts the verified download and
  // the installer by itself, so the only press left is Android's own - and on a
  // device that grants the silent session there is no press at all.
  for (const [label, source] of [['admin', adminActivity], ['customer', activity]]) {
    // 1. The gate auto-starts the update instead of waiting for a tap.
    assert.match(source, /startGateUpdate\(sameSigner, apkName, hash, versionName\)/, label);
    assert.match(source, /private void startGateUpdate\(boolean sameSigner, String apkName, String hash,/, label);
    assert.match(source, /gateUpdateStarted = true;/, label);
    // ...and its copy no longer tells the user to tap an in-app button.
    assert.doesNotMatch(source, /Tap Update to install it right here/, label);
    assert.match(source, /Press Install/, label);
    // 2. The silent session is requested wherever Android can honour it, with
    //    the permission and targetSdk the API reference requires.
    assert.match(
      source,
      /installRequestedSilent = allowSilentInstall\s*&& Build\.VERSION\.SDK_INT >= 31 && canInstallUpdates\(\)/,
      label
    );
    // 3. A cancelled or failed install is not re-opened in a loop: the installer
    //    is remembered per version and the Update button retries it explicitly.
    assert.match(source, /private void markInstallerPrompted\(\)/, label);
    assert.match(source, /putString\(PREF_PROMPTED_VERSION, version\)/, label);
    assert.match(source, /requested\.equals\(prefs\.getString\(PREF_PROMPTED_VERSION, ""\)\)/, label);
    assert.match(source, /versionName\.equals\(prefs\.getString\(PREF_PROMPTED_VERSION, ""\)\)/, label);
    assert.match(source, /\.remove\(PREF_PROMPTED_VERSION\)/, label);
    // 4. When Android insists, the gate says whose screen it is instead of
    //    leaving the owner guessing why a tap still appeared.
    assert.match(source, /hint\.setText\(/, label);
    assert.match(source, /always asks before an update installs/, label);
    // 5. Nothing in the silent path may become the only path.
    assert.match(source, /PackageInstaller\.STATUS_PENDING_USER_ACTION/, label);
    assert.match(source, /openSystemInstaller\(pendingInstallUri\)/, label);
    assert.match(source, /manual\.setText\("Download manually"\)/, label);
    assert.match(source, /Uri\.parse\(UPDATE_REPO_URL \+ apkName\)/, label);
    assert.match(source, /Android may ask again on future updates/, label);
    assert.match(source, /connection\.setUseCaches\(false\)/, label);
    assert.match(source, /connection\.setRequestProperty\("Cache-Control", "no-cache"\)/, label);
  }
});

test('android wrapper shows price-alert notifications through a native bridge', () => {
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(activity, /addJavascriptInterface\(new NotificationBridge\(\), "SJNative"\)/);
  assert.match(activity, /NotificationChannel\(/);
  assert.match(activity, /@JavascriptInterface\s+public boolean showPriceAlert/);
  // A blocked app toggle or a blocked "Price alerts" channel must read as blocked, never as a
  // granted-looking yes that swallows the notification without a trace.
  assert.match(activity, /getNotificationChannel\(CHANNEL_PRICE_ALERTS\)/);
  assert.match(activity, /IMPORTANCE_NONE/);
  assert.match(activity, /notificationsBlocked\(/);
  const app = read('app.js');
  assert.match(app, /function nativeNotifier\(\)/);
  assert.match(app, /sj-native-notify-permission/);
  assert.match(app, /function priceAlertNotifyState\(\)/);
});

test('android wrapper exposes a thread-safe native share bridge on SJNative', () => {
  assert.match(activity, /@JavascriptInterface\s+public boolean shareText\(String title, String text\)/);
  assert.match(activity, /Intent\.ACTION_SEND/);
  assert.match(activity, /Intent\.createChooser\(/);
  assert.match(activity, /runOnUiThread\(\(\) -> \{\s+if \(!isLocalPage\(\)\) \{\s+return;\s+\}/);
  const app = read('app.js');
  assert.match(app, /function nativeShareBridge\(\)/);
});

test('wrapper is dependency-free: no proprietary or AndroidX libraries', () => {
  assert.doesNotMatch(gradle, /implementation\s|api\s+['"]|compileOnly\s/);
  // Dependency coordinates and imports only — comments legitimately name the
  // forbidden stacks while explaining why they are absent.
  assert.doesNotMatch(gradle, /['"][^\n'"]*(play-services|firebase|androidx|com\.google\.android)/i);
  assert.doesNotMatch(activity, /^import\s+(?:com\.google|androidx)/m);
  assert.match(read('android/gradle.properties'), /android\.useAndroidX=false/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:allowBackup="false"/);
});

test('release signing is env-gated so F-Droid builders still get an unsigned APK', () => {
  assert.match(gradle, /ANDROID_RELEASE_KEYSTORE_FILE/);
  assert.match(gradle, /hasReleaseKeystore/);
  assert.match(gradle, /signingConfig signingConfigs\.getByName\('release'\)/);
  // No keystore material may ever be committed.
  const workflows = read('.github/workflows/android.yml');
  assert.match(workflows, /ANDROID_RELEASE_KEYSTORE_BASE64/);
  // Keys and passwords must never be uploaded as run artifacts (public repo:
  // anyone can download them). No upload step may reference signing material.
  assert.doesNotMatch(workflows, /fdroid-signing-backup|signing-backup|passwords\.txt/);
  assert.doesNotMatch(workflows, /upload-artifact[\s\S]{0,300}keystore/i);
  const gitignore = read('.gitignore');
  for (const pattern of ['passwords.txt', 'keystore.b64', 'release-keystore*']) {
    assert.ok(gitignore.split('\n').includes(pattern), `.gitignore must ignore ${pattern}`);
  }
  assert.match(workflows, /fdroidserver/);
  assert.match(workflows, /fdroid\/repo/);
  assert.match(workflows, /index-v1\.json/);
  const docs = read('docs/FDROID.md');
  assert.match(docs, /^\s*<https:\/\/satyanarayanjewellery\.github\.io\/shop\/fdroid\/repo\/>\.\s*$/m);
  assert.match(docs, /Never commit the keystore/);
});

test('bundled APK covers every sw.js SHELL entry so the service worker installs', () => {
  // sw.js install calls cache.addAll(SHELL): one missing bundled asset rejects the
  // whole install, so the customer APK would never register its service worker.
  const shellMatch = read('sw.js').match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'sw.js must define SHELL');
  const entries = [...shellMatch[1].matchAll(/'([^']+)'/g)]
    .map(m => m[1].replace(/^\.\//, ''));
  assert.ok(entries.length >= 15, 'SHELL precache looks unexpectedly short');

  const includes = [...gradle.matchAll(/include '([^']+)'/g)].map(m => m[1]);
  assert.ok(includes.length > 0, 'syncWebAssets must declare its include patterns');
  const matchesInclude = (pattern, rel) => {
    const re = pattern.split('**')
      .map(part => part.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
      .join('.*');
    return new RegExp(`^${re}$`).test(rel);
  };
  for (const rel of entries) {
    assert.ok(existsSync(new URL(`../${rel}`, import.meta.url)), `SHELL entry missing from repo: ${rel}`);
    assert.ok(
      includes.some(pattern => matchesInclude(pattern, rel)),
      `syncWebAssets must bundle SHELL entry ${rel}`
    );
  }

  const mimeFor = javaMethod(activity, 'private static String mimeFor(String path)');
  for (const ext of new Set(entries.map(rel => rel.slice(rel.lastIndexOf('.'))))) {
    const line = mimeFor.split('\n').find(l => l.includes(`lower.endsWith("${ext}")`));
    assert.ok(line && /return "(?!application\/octet-stream)/.test(line),
      `mimeFor must serve ${ext} assets with a real MIME type`);
  }
  assert.match(mimeFor, /lower\.endsWith\("\.woff2"\)\) return "font\/woff2"/);
});

test('wrapper serves the bundled customer shell, keeps data live-first, blocks Admin', () => {
  // Bundled whitelist mirrors the customer shell and never includes admin/.
  for (const asset of ['index.html', 'legal.html', 'offline.html', 'shop-config.js', 'catalog/products.json']) {
    assert.ok(gradle.includes(`include '${asset}'`), `build.gradle must bundle ${asset}`);
  }
  assert.doesNotMatch(gradle, /include\s+'admin\//);
  assert.match(activity, /sjpricedesk\.local/);
  assert.match(activity, /getAssets\(\)\.open\("www\/" \+ clean\)/);
  for (const livePath of ['/shop-config.js', '/catalog/products.json', '/catalog/statutory-rates.json']) {
    assert.ok(activity.includes(livePath), `live-first path missing: ${livePath}`);
  }
  assert.match(activity, /isAdminPath/);
  assert.match(activity, /admin_blocked_message/);
  // External hand-off and native downloads are the wrapper's native value-add.
  assert.match(activity, /Intent\.ACTION_DIAL/);
  assert.match(activity, /DownloadManager/);
});

test('fastlane listing metadata is present and F-Droid-shaped', () => {
  const short = read('fastlane/metadata/android/en-US/short_description.txt').trim();
  assert.ok(short.length > 0 && short.length < 80, `short description must be <80 chars, got ${short.length}`);
  assert.ok(!short.endsWith('.'), 'short description must not end with a dot');
  assert.ok(read('fastlane/metadata/android/en-US/full_description.txt').trim().length > 200);
  const changelog = new URL(
    `../fastlane/metadata/android/en-US/changelogs/${androidVersionCode(pkg.version)}.txt`,
    import.meta.url
  );
  assert.ok(existsSync(changelog), 'changelog must exist for the current versionCode');
  assert.ok(readFileSync(changelog, 'utf8').trim().length <= 500);
  const icon = new URL('../fastlane/metadata/android/en-US/images/icon.png', import.meta.url);
  assert.ok(existsSync(icon) && statSync(icon).size > 10000, 'listing icon must be a real PNG');
  for (const res of ['android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png']) {
    assert.ok(statSync(new URL(`../${res}`, import.meta.url)).size > 10000, `${res} missing`);
  }
});

test('draft fdroiddata metadata matches the build it describes', () => {
  assert.match(fdroidYml, /License: Apache-2\.0/);
  assert.match(fdroidYml, /Repo: https:\/\/github\.com\/satyanarayanjewellery\/shop/);
  assert.match(fdroidYml, /subdir: android/);
  assert.match(fdroidYml, new RegExp(`versionName: ${pkg.version.replaceAll('.', '\\.')}`));
  assert.match(fdroidYml, new RegExp(`versionCode: ${androidVersionCode(pkg.version)}\\b`));
  assert.match(fdroidYml, /AutoUpdateMode: Version/);
  assert.match(fdroidYml, /UpdateCheckMode: Tags/);
  assert.match(fdroidYml, /- NonFreeNet/);
});

test('android CI workflow is SHA-pinned and builds the F-Droid way', () => {
  const workflow = read('.github/workflows/android.yml');
  const refs = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(refs.length >= 2, 'workflow should use pinned actions');
  for (const ref of refs) {
    assert.match(ref, /@[0-9a-f]{40}$/, `action ${ref} must be pinned to a 40-char SHA`);
  }
  assert.match(workflow, /assembleRelease/);
  assert.match(workflow, /contents: read/);
  assert.ok(existsSync(new URL('../docs/FDROID.md', import.meta.url)));
});

test('GitHub Release carries the signed APKs that F-Droid serves, never a debug build', () => {
  const workflow = read('.github/workflows/android.yml');
  // The versioned release copies come from the signed release outputs, are
  // uploaded under the plain (non-debug) names, and only when the stable
  // signing secret is configured - a throwaway-key bootstrap build must
  // never be published under a release name.
  assert.match(workflow, /cp android\/sj-price-desk-release\.apk "sj-price-desk-\$\{VERSION\}\.apk"/);
  assert.match(workflow, /cp android\/sj-price-desk-admin-release\.apk "sj-price-desk-admin-\$\{VERSION\}\.apk"/);
  assert.match(workflow, /HAVE_SIGNING_SECRET: \$\{\{ secrets\.ANDROID_RELEASE_KEYSTORE_BASE64 != '' \}\}/);
  assert.match(workflow, /if \[ "\$HAVE_SIGNING_SECRET" = "true" \]; then/);
  assert.match(
    workflow,
    /gh release upload "v\$\{VERSION\}" "sj-price-desk-\$\{VERSION\}\.apk" "sj-price-desk-admin-\$\{VERSION\}\.apk" --clobber/
  );
  // Debug test builds stay attached under their "-debug" names...
  assert.match(
    workflow,
    /gh release upload "v\$\{VERSION\}" "sj-price-desk-\$\{VERSION\}-debug\.apk" "sj-price-desk-admin-\$\{VERSION\}-debug\.apk" --clobber/
  );
  // ...and are never copied into the F-Droid repo working directory: the
  // repo indexes only the signed release APKs, under the same plain names.
  assert.doesNotMatch(workflow, /\$WORK\/repo\/[^"\n]*debug/);
  assert.match(workflow, /cp "android\/sj-price-desk-release\.apk" "\$WORK\/repo\/sj-price-desk-\$\{VERSION\}\.apk"/);
  assert.match(workflow, /cp "android\/sj-price-desk-admin-release\.apk" "\$WORK\/repo\/sj-price-desk-admin-\$\{VERSION\}\.apk"/);
  // The owner-facing docs say the same, including the signature-mismatch fix.
  const docs = read('docs/FDROID.md');
  assert.match(docs, /sj-price-desk-<version>\.apk/);
  assert.match(docs, /never[/ ]index a debug/);
  assert.match(docs, /Signature mismatch, can't install/);
});

test('Play Protect appeal pack stays ready to file and the self-updater stays kept', () => {
  // Owner decision (2026-12-26): keep the in-app self-updater and its
  // permissions, and appeal the "Harmful app blocked" verdict instead of
  // removing the feature - so both manifests must keep declaring them.
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android\.permission\.UPDATE_PACKAGES_WITHOUT_USER_ACTION/);
  assert.match(adminManifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(adminManifest, /android\.permission\.UPDATE_PACKAGES_WITHOUT_USER_ACTION/);
  // The pack must carry everything the form needs for both blocked APKs:
  // packages, file hashes, the shared certificate fingerprint, the appeal
  // form, and the justification that installs are same-package only.
  const appeal = read('docs/PLAY_PROTECT_APPEAL.md');
  assert.match(appeal, /io\.github\.satyanarayanjewellery\.pricedesk[`\s]/);
  assert.match(appeal, /io\.github\.satyanarayanjewellery\.pricedesk\.admin/);
  assert.match(appeal, /c676b93abb7cf87ca51d6f1cec59cf665fb862a37d003d6a9b2e103b4c7d5368/);
  assert.match(appeal, /09ce92a48184b50f9f203a679b2f144ddb5a1a321e3f3c4f3a28d83ee4b8ac53/);
  assert.match(appeal, /74FBF725353DA75F79480AF7B18BD11917C691A65C08FEFF37A9E151A5CD27C7/);
  assert.match(appeal, /^.*https:\/\/support\.google\.com\/googleplay\/android-developer\/contact\/protectappeals.*$/m);
  assert.match(appeal, /REQUEST_INSTALL_PACKAGES/);
  assert.match(appeal, /UPDATE_PACKAGES_WITHOUT_USER_ACTION/);
  assert.match(appeal, /never installs other apps|never to install any other app/);
  assert.match(appeal, /VirusTotal/);
  // And the user-facing docs must point installers at it before they tap
  // "Install anyway" on a browser download.
  assert.match(read('docs/FDROID.md'), /PLAY_PROTECT_APPEAL\.md/);
  assert.match(read('README.md'), /PLAY_PROTECT_APPEAL\.md/);
});

test('appeal pack generator rebuilds fresh hashes and form-ready texts from the F-Droid index', () => {
  const index = JSON.parse(read('fdroid/repo/index-v1.json'));
  const pack = buildAppealPack(index);
  assert.equal(pack.entries.length, 2);
  assert.equal(pack.entries[0].packageName, 'io.github.satyanarayanjewellery.pricedesk');
  assert.equal(pack.entries[1].packageName, 'io.github.satyanarayanjewellery.pricedesk.admin');
  for (const entry of pack.entries) {
    // Every published entry is reflected verbatim, and the paste text the
    // owner submits stays inside the form's 1000-character limit.
    const apk = readFileSync(new URL(`../fdroid/repo/${entry.apkName}`, import.meta.url));
    assert.equal(entry.hash, createHash('sha256').update(apk).digest('hex'));
    assert.equal(entry.size, apk.length);
    assert.match(pack.text, new RegExp(entry.hash));
    assert.match(pack.text, new RegExp(entry.apkName.replaceAll('.', '\\.')));
    assert.ok(entry.pasteText.length <= 1000, `${entry.appName} paste text is ${entry.pasteText.length} chars`);
    assert.match(entry.pasteText, /<PASTE RESULT>/);
    assert.match(entry.pasteText, /never installs other apps/);
  }
  assert.equal(pack.fingerprint, pack.entries[0].signer);
  assert.match(pack.text, /^.*https:\/\/support\.google\.com\/googleplay\/android-developer\/contact\/protectappeals.*$/m);
  // With a VirusTotal result supplied, only that app's placeholder is filled.
  const [customer] = pack.entries;
  const withVt = buildAppealPack(index, {
    virusTotalResults: { [customer.hash]: { malicious: 0, suspicious: 0, harmless: 70, undetected: 2 } }
  });
  assert.match(withVt.entries[0].pasteText, /VirusTotal result: 0 malicious, 0 suspicious \(72 engines\)\./);
  assert.doesNotMatch(withVt.entries[0].pasteText, /<PASTE RESULT>/);
  assert.match(withVt.entries[1].pasteText, /<PASTE RESULT>/);
  assert.equal(formatVirusTotalResult(null), null);
  assert.equal(formatVirusTotalResult('0/72 detections'), '0/72 detections');
});

test('VirusTotal automation uploads the APK and polls to a completed analysis (mocked fetch)', async () => {
  const customerApk = JSON.parse(read('fdroid/repo/index-v1.json'))
    .packages['io.github.satyanarayanjewellery.pricedesk'][0].apkName;
  const apkPath = new URL(`../fdroid/repo/${customerApk}`, import.meta.url).pathname;
  const calls = [];
  const queue = [
    { data: { id: 'analysis-1', attributes: { sha256: 'c676b93abb7cf87ca51d6f1cec59cf665fb862a37d003d6a9b2e103b4c7d5368' } } },
    { data: { attributes: { status: 'queued' } } },
    { data: { attributes: { status: 'completed' } } },
    { data: { attributes: { last_analysis_stats: { harmless: 70, malicious: 0, suspicious: 0, undetected: 2 } } } }
  ];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, json: async () => queue.shift() };
  };
  const stats = await uploadAndScanVirusTotal(apkPath, 'test-key', {
    fetchImpl,
    sleep: async () => {},
    pollDelayMs: 1
  });
  assert.deepEqual(stats, { harmless: 70, malicious: 0, suspicious: 0, undetected: 2 });
  assert.equal(calls.length, 4);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].url, 'https://www.virustotal.com/api/v3/files');
  assert.ok(calls[0].options.body instanceof FormData);
  for (const call of calls) assert.equal(call.options.headers['x-apikey'], 'test-key');
  assert.ok(calls[3].url.startsWith('https://www.virustotal.com/api/v3/files/c676b93a'));
});

test('Android workflow auto-generates the appeal pack after publishing the F-Droid index', () => {
  const workflow = read('.github/workflows/android.yml');
  assert.match(workflow, /name: Generate Play Protect appeal pack/);
  assert.match(workflow, /node \.github\/scripts\/play-protect-appeal\.mjs --index fdroid\/repo\/index-v1\.json --repo-dir fdroid\/repo --out "\$OUT"/);
  assert.match(workflow, /VIRUSTOTAL_API_KEY: \$\{\{ secrets\.VIRUSTOTAL_API_KEY \}\}/);
  assert.match(workflow, /PLAY_PROTECT_APPEAL|play-protect-appeal-v\$\{VERSION\}\.txt/);
  assert.match(workflow, /gh release upload "v\$\{VERSION\}" "\$OUT" --clobber/);
  assert.match(workflow, /name: play-protect-appeal-pack/);
  assert.match(workflow, /GITHUB_STEP_SUMMARY/);
  // The automation must stay documentation-visible for the owner.
  assert.match(read('docs/PLAY_PROTECT_APPEAL.md'), /VIRUSTOTAL_API_KEY/);
  assert.match(read('docs/PLAY_PROTECT_APPEAL.md'), /play-protect-appeal\.mjs/);
});
