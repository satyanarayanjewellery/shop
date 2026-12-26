import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const ADMIN_ID = 'io.github.satyanarayanjewellery.pricedesk.admin';
const iosVersionCode = (v) => {
  const [major, minor, patch] = v.split('.').map(Number);
  return major * 10000 + minor * 100 + patch;
};
const pngSize = (rel) => {
  const buf = readFileSync(new URL(`../${rel}`, import.meta.url));
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${rel} must be a PNG`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
};

const xcconfig = read('ios/Version.xcconfig');
const adminPbx = read('ios/SJAdminDesk.xcodeproj/project.pbxproj');
const adminScheme = read('ios/SJAdminDesk.xcodeproj/xcshareddata/xcschemes/SJAdminDesk.xcscheme');
const adminInfo = read('ios/SJAdminDesk/Info.plist');
const adminWebView = read('ios/SJAdminDesk/AdminWebView.swift');
const adminContentView = read('ios/SJAdminDesk/AdminContentView.swift');
const adminAppEntry = read('ios/SJAdminDesk/SJAdminDeskApp.swift');
const workflow = read('.github/workflows/ios.yml');

test('Admin iOS wrapper shares the lockstepped version with package.json', () => {
  // Same Version.xcconfig as the customer app: one version for the whole shop.
  assert.match(xcconfig, new RegExp(`MARKETING_VERSION = ${pkg.version.replaceAll('.', '\\.')}\\b`));
  assert.match(xcconfig, new RegExp(`CURRENT_PROJECT_VERSION = ${iosVersionCode(pkg.version)}\\b`));
  assert.match(adminInfo, /CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/);
  assert.match(adminInfo, /CFBundleVersion<\/key>\s*<string>\$\(CURRENT_PROJECT_VERSION\)<\/string>/);
  assert.match(adminPbx, /baseConfigurationReference = [0-9A-F]{24} \/\* Version\.xcconfig \*\//);
  assert.match(adminPbx, /sourceTree = SOURCE_ROOT/);
});

test('Admin iOS project identity: admin bundle id, portrait iPhone-only, iOS 15 floor', () => {
  assert.match(adminPbx, new RegExp(`PRODUCT_BUNDLE_IDENTIFIER = ${ADMIN_ID.replaceAll('.', '\\.')};`));
  assert.match(adminPbx, /IPHONEOS_DEPLOYMENT_TARGET = 15\.0;/);
  assert.match(adminPbx, /TARGETED_DEVICE_FAMILY = 1;/);
  assert.match(adminPbx, /SWIFT_VERSION = 5\.0;/);
  assert.match(adminPbx, /INFOPLIST_FILE = SJAdminDesk\/Info\.plist;/);
  assert.match(adminPbx, /ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;/);
  assert.match(adminInfo, /CFBundleDisplayName<\/key>\s*<string>SJ Admin Desk<\/string>/);
  assert.match(adminInfo, /UISupportedInterfaceOrientations[\s\S]*UIInterfaceOrientationPortrait/);
  assert.match(adminInfo, /UIStatusBarStyle<\/key>\s*<string>UIStatusBarStyleLightContent/);
  assert.doesNotMatch(adminInfo, /NSAllowsArbitraryLoads/);
});

test('Admin iOS app loads the desk live and bundles nothing', () => {
  assert.match(adminWebView, /https:\/\/satyanarayanjewellery\.github\.io\/shop\/admin\//);
  assert.match(adminWebView, /liveHost = "satyanarayanjewellery\.github\.io"/);
  assert.match(adminWebView, /url\.path\.hasPrefix\(AdminWebView\.liveBasePath\)/);
  assert.match(adminWebView, /liveBasePath = "\/shop\/"/);
  // Nothing is bundled: no sync script phase, no www/, no web files in the target.
  assert.doesNotMatch(adminPbx, /PBXShellScriptBuildPhase/);
  assert.doesNotMatch(adminPbx, /sync-web-assets/);
  assert.doesNotMatch(adminPbx, /www\//);
  assert.ok(!existsSync(new URL('../ios/SJAdminDesk/www', import.meta.url)), 'admin app must not carry www/');
});

test('Admin iOS navigation confinement: /shop/ in-app, everything else out, /admin/ allowed', () => {
  assert.match(adminWebView, /func webView\(_ webView: WKWebView, decidePolicyFor navigationAction/);
  assert.match(adminWebView, /isLiveDesk\(url\)/);
  assert.match(adminWebView, /UIApplication\.shared\.open\(url\)/);
  assert.match(adminWebView, /createWebViewWith/);             // target=_blank is routed, never spawned
  assert.match(adminWebView, /runJavaScriptTextInputPanelWithPrompt/);
  // Crucially there is NO admin block here — /admin/ must stay reachable.
  assert.doesNotMatch(adminWebView, /isAdminPath/);
  assert.doesNotMatch(adminWebView, /The Admin Desk is not part of this customer app/);
});

test('Admin iOS app carries no notification bridge (the admin PWA has none)', () => {
  for (const source of [adminWebView, adminContentView, adminAppEntry, adminPbx, adminInfo]) {
    assert.doesNotMatch(source, /SJNative|NotificationBridge|UNUserNotificationCenter|showPriceAlert|UIBackgroundModes/);
  }
});

test('Admin iOS app ships no self-updater: Apple 2.5.2 forbids downloaded code', () => {
  for (const source of [adminWebView, adminContentView, adminAppEntry, adminPbx]) {
    assert.doesNotMatch(source, /PackageInstaller|REQUEST_INSTALL_PACKAGES|downloadAndInstall|apk|DownloadManager/i);
  }
  // Android-flavoured strings may appear only in the README, explained as absent.
  const readme = read('ios/README.md');
  assert.match(readme, /2\.5\.2/);
});

test('Admin iOS offline handling mirrors Android: branded connection-error page', () => {
  assert.match(adminWebView, /loadHTMLString/);
  assert.match(adminWebView, /Couldn't reach the showroom\./);
  assert.match(adminWebView, /didFailProvisionalNavigation/);
  assert.match(adminWebView, /showConnectionError\(webView\)/);
});

test('Admin iOS shell mirrors Android: branded veil, launch screen, light status bar', () => {
  assert.match(adminAppEntry, /AdminContentView\(\)/);
  assert.match(adminContentView, /SJ ADMIN DESK/);
  assert.match(adminContentView, /AdminLoadingOverlay/);
  assert.match(adminContentView, /ProgressView/);
  assert.match(adminContentView, /#070506|0\.027/);
  assert.match(adminInfo, /UILaunchScreen/);
  assert.match(adminInfo, /UIColorName<\/key>\s*<string>LaunchBackground<\/string>/);
  assert.match(adminInfo, /UIImageName<\/key>\s*<string>LaunchLogo<\/string>/);
  const contents = JSON.parse(read('ios/SJAdminDesk/Assets.xcassets/AppIcon.appiconset/Contents.json'));
  assert.equal(contents.images.length, 9);
  const byFile = Object.fromEntries(contents.images.filter((i) => i.filename).map((i) => [i.filename, i]));
  for (const [file, [w, h]] of Object.entries({
    'AppIcon-20@2x.png': [40, 40], 'AppIcon-20@3x.png': [60, 60],
    'AppIcon-29@2x.png': [58, 58], 'AppIcon-29@3x.png': [87, 87],
    'AppIcon-40@2x.png': [80, 80], 'AppIcon-40@3x.png': [120, 120],
    'AppIcon-60@2x.png': [120, 120], 'AppIcon-60@3x.png': [180, 180],
    'AppIcon-1024.png': [1024, 1024],
  })) {
    assert.ok(byFile[file], `${file} must be listed in Contents.json`);
    assert.deepEqual(pngSize(`ios/SJAdminDesk/Assets.xcassets/AppIcon.appiconset/${file}`), [w, h], `${file} size`);
  }
});

test('Admin iOS app collects no data and tracks nothing (privacy manifest)', () => {
  const privacy = read('ios/SJAdminDesk/PrivacyInfo.xcprivacy');
  assert.match(privacy, /NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(privacy, /NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
  assert.match(privacy, /NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
});

test('iOS CI builds both apps from pinned actions and checks the admin shell', () => {
  const refs = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(refs.length >= 1, 'workflow should use pinned actions');
  for (const ref of refs) {
    assert.match(ref, /@[0-9a-f]{40}$/, `action ${ref} must be pinned to a 40-char SHA`);
  }
  assert.match(workflow, /SJAdminDesk\.xcodeproj/);
  assert.match(workflow, /-scheme SJAdminDesk/);
  assert.match(workflow, /SJAdminDesk\.app/);
  assert.match(workflow, /io\.github\.satyanarayanjewellery\.pricedesk\.admin/);
  // The verification refuses to pass if a www/ directory sneaks into the admin app.
  assert.match(workflow, /must not bundle web assets/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/);
});

test('Admin iOS project and shared scheme agree, and the project opens on Xcode 15+', () => {
  const blueprint = adminScheme.match(/BlueprintIdentifier = "([0-9A-F]{24})"/);
  assert.ok(blueprint, 'scheme references a buildable');
  assert.ok(adminPbx.includes(`${blueprint[1]} /* SJAdminDesk */`), 'scheme blueprint exists in the project');
  assert.match(adminScheme, /container:SJAdminDesk\.xcodeproj/);
  assert.match(adminPbx, /objectVersion = 56/);
  assert.match(adminPbx, /compatibilityVersion = "Xcode 14\.0"/);
});

test('Admin iOS bundle id matches the Android admin applicationId', () => {
  const gradle = read('android/admin/build.gradle');
  const applicationId = gradle.match(/applicationId '([^']+)'/)[1];
  assert.equal(applicationId, ADMIN_ID);
  assert.ok(existsSync(new URL('../ios/SJAdminDesk.xcodeproj/project.pbxproj', import.meta.url)));
});
