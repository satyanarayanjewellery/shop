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
