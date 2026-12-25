import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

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
const adminFdroidYml = read(`android/fdroid/${adminId}.yml`);
const fdroidYml = read(`android/fdroid/${APP_ID}.yml`);
const androidVersionCode = (v) => {
  const [major, minor, patch] = v.split('.').map(Number);
  return major * 10000 + minor * 100 + patch;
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
  assert.match(adminActivity, /expected\.equalsIgnoreCase\(sha256OfUri\(uri\)\)/);
  assert.match(adminActivity, /if \(matches\) \{\s*installApk\(uri\);/);
  assert.match(adminActivity, /getPackageInstaller\(\)/);
  assert.match(adminActivity, /params\.setAppPackageName\(getPackageName\(\)\)/);
  assert.match(adminActivity, /params\.setRequireUserAction\(PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED\)/);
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
  assert.match(activity, /expected\.equalsIgnoreCase\(sha256OfUri\(uri\)\)/);
  assert.match(activity, /if \(matches\) \{\s*installApk\(uri\);/);
  assert.match(activity, /getPackageInstaller\(\)/);
  assert.match(activity, /params\.setRequireUserAction\(PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED\)/);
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
  // Xiaomi/HyperOS (MIUI) aborts USER_ACTION_NOT_REQUIRED sessions with
  // INSTALL_FAILED_ABORTED before any confirmation window, so a silent
  // request must never be the only path: Xiaomi devices skip it up front,
  // every other device retries once with user action when its firmware
  // refuses, and the classic installer intent is the last resort.
  for (const [label, source] of [['admin', adminActivity], ['customer', activity]]) {
    assert.match(source, /installDownloadedApk\(uri, !isXiaomiFamilyDevice\(\)\)/, label);
    assert.match(source, /manufacturer\.contains\("xiaomi"\)/, label);
    assert.match(source, /brand\.contains\("redmi"\)/, label);
    assert.match(source, /brand\.contains\("poco"\)/, label);
    assert.match(source, /installRequestedSilent = allowSilentInstall/, label);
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
  }
});

test('android wrapper shows price-alert notifications through a native bridge', () => {
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(activity, /addJavascriptInterface\(new NotificationBridge\(\), "SJNative"\)/);
  assert.match(activity, /NotificationChannel\(/);
  assert.match(activity, /@JavascriptInterface\s+public boolean showPriceAlert/);
  const app = read('app.js');
  assert.match(app, /function nativeNotifier\(\)/);
  assert.match(app, /sj-native-notify-permission/);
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
  assert.match(workflows, /fdroid-signing-backup/);
  assert.match(workflows, /fdroidserver/);
  assert.match(workflows, /fdroid\/repo/);
  assert.match(workflows, /index-v1\.json/);
  const docs = read('docs/FDROID.md');
  assert.match(docs, /^\s*<https:\/\/satyanarayanjewellery\.github\.io\/shop\/fdroid\/repo\/>\.\s*$/m);
  assert.match(docs, /Never commit the keystore/);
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
