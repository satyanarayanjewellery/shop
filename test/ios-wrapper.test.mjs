import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const APP_ID = 'io.github.satyanarayanjewellery.pricedesk';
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
const sync = read('ios/scripts/sync-web-assets.sh');
const pbx = read('ios/SJPriceDesk.xcodeproj/project.pbxproj');
const scheme = read('ios/SJPriceDesk.xcodeproj/xcshareddata/xcschemes/SJPriceDesk.xcscheme');
const info = read('ios/SJPriceDesk/Info.plist');
const localSchemeHandler = read('ios/SJPriceDesk/LocalSchemeHandler.swift');
const webView = read('ios/SJPriceDesk/WebView.swift');
const notificationBridge = read('ios/SJPriceDesk/NotificationBridge.swift');
const contentView = read('ios/SJPriceDesk/ContentView.swift');
const appEntry = read('ios/SJPriceDesk/SJPriceDeskApp.swift');

test('iOS wrapper version stays in lockstep with package.json', () => {
  assert.match(xcconfig, new RegExp(`MARKETING_VERSION = ${pkg.version.replaceAll('.', '\\.')}\\b`));
  assert.match(xcconfig, new RegExp(`CURRENT_PROJECT_VERSION = ${iosVersionCode(pkg.version)}\\b`));
  assert.match(info, /CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/);
  assert.match(info, /CFBundleVersion<\/key>\s*<string>\$\(CURRENT_PROJECT_VERSION\)<\/string>/);
});

test('iOS project identity: customer bundle id, portrait iPhone-only, iOS 15 floor', () => {
  assert.match(pbx, new RegExp(`PRODUCT_BUNDLE_IDENTIFIER = ${APP_ID.replaceAll('.', '\\.')};`));
  assert.match(pbx, /IPHONEOS_DEPLOYMENT_TARGET = 15\.0;/);
  assert.match(pbx, /TARGETED_DEVICE_FAMILY = 1;/);
  assert.match(pbx, /SWIFT_VERSION = 5\.0;/);
  assert.match(pbx, /INFOPLIST_FILE = SJPriceDesk\/Info\.plist;/);
  assert.match(pbx, /ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;/);
  // The versioned app name and scheme are consistent with the Android lockup.
  assert.match(info, new RegExp(`CFBundleDisplayName</key>\\s*<string>SJ Price Desk</string>`));
  assert.match(info, /UISupportedInterfaceOrientations[\s\S]*UIInterfaceOrientationPortrait/);
  assert.match(info, /UIStatusBarStyle<\/key>\s*<string>UIStatusBarStyleLightContent/);
  // No App Transport Security exceptions: the app only talks HTTPS and its own scheme.
  assert.doesNotMatch(info, /NSAllowsArbitraryLoads/);
});

test('iOS build phase bundles the same web shell the Android wrapper bundles', () => {
  const gradle = read('android/app/build.gradle');
  const gradleIncludes = [...gradle.matchAll(/include '([^']+)'/g)].map((m) => m[1]);
  assert.ok(gradleIncludes.length >= 10, 'android whitelist parsed');
  for (const inc of gradleIncludes) {
    if (inc.endsWith('/**')) {
      const dir = inc.slice(0, -3).replace(/\/$/, '');
      assert.ok(sync.includes(`${dir}`), `sync-web-assets.sh must carry ${inc} (dir ${dir})`);
    } else {
      assert.ok(sync.includes(inc), `sync-web-assets.sh must carry ${inc}`);
    }
  }
  // The iOS whitelist does carry one improvement: css-referenced fonts.
  assert.ok(sync.includes('fonts'), 'the iOS bundle carries fonts/');
  // Admin is never bundled — verified on the actual copy lists, not the prose.
  const lists = sync.split('FILES=')[1].split('DIRS=')[1].split('REQUIRED=')[0];
  assert.doesNotMatch(lists, /admin/i);
  assert.ok(sync.includes('sync-web-assets'), 'script is referenced');
  const syncMode = statSync(new URL('../ios/scripts/sync-web-assets.sh', import.meta.url)).mode;
  assert.ok((syncMode & 0o111) !== 0, 'sync-web-assets.sh must be executable');
  // The phase runs after Resources and before signing, and writes only into the build dir.
  assert.match(pbx, /PBXShellScriptBuildPhase/);
  assert.match(pbx, /\$SRCROOT\/scripts\/sync-web-assets\.sh/);
});

test('iOS local origin refuses traversal, hides the service worker and blocks nothing else admin-shaped fails closed', () => {
  assert.match(localSchemeHandler, /sjpricedesk/);
  assert.match(localSchemeHandler, /static let host = "local"/);
  assert.match(localSchemeHandler, /"\/shop-config\.js"/);
  assert.match(localSchemeHandler, /"\/catalog\/products\.json"/);
  assert.match(localSchemeHandler, /"\/catalog\/statutory-rates\.json"/);
  assert.match(localSchemeHandler, /"\/catalog\/media\/"/);
  assert.match(localSchemeHandler, /satyanarayanjewellery\.github\.io\/shop/);
  assert.match(localSchemeHandler, /if path == "\/sw\.js"/);
  assert.match(localSchemeHandler, /"\.\."/);
  assert.match(localSchemeHandler, /isAdminPath/);
  // Live-first with bundled fallback, not either/or.
  assert.match(localSchemeHandler, /serveBundled\(task, path: path\)/);
});

test('iOS navigation policy blocks the Admin Desk everywhere and opens everything else outside', () => {
  assert.match(webView, /func webView\(_ webView: WKWebView, decidePolicyFor navigationAction/);
  assert.match(webView, /isAdminPath\(url\)/);
  assert.match(webView, /The Admin Desk is not part of this customer app\./);
  assert.match(webView, /UIApplication\.shared\.open\(url\)/);
  assert.match(webView, /satyanarayanjewellery\.github\.io/);
  assert.match(webView, /url\.path\.hasPrefix\("\/shop\/"\)/);
  assert.match(webView, /localOfflineURL/);       // offline.html fallback
  assert.match(webView, /createWebViewWith/);     // target=_blank is routed, never spawned
  assert.match(webView, /runJavaScriptTextInputPanelWithPrompt/); // JS confirm/prompt panels work
});

test('iOS price-alert bridge speaks the exact SJNative contract the web shell expects', () => {
  assert.match(notificationBridge, /static let messageHandlerName = "SJNative"/);
  assert.match(notificationBridge, /window\.SJNative/);
  assert.match(notificationBridge, /window\.__SJNativePermission/);
  assert.match(notificationBridge, /sj-native-notify-permission/);
  assert.match(notificationBridge, /showPriceAlert/);
  assert.match(notificationBridge, /UNUserNotificationCenter/);
  assert.match(notificationBridge, /prefix\(64\)/); // same 64-char tag clamp as Android
  // And the web app's own contract still matches this bridge.
  const appJs = read('app.js');
  assert.match(appJs, /window\.SJNative/);
  assert.match(appJs, /sj-native-notify-permission/);
});

test('iOS app shell mirrors Android: branded loading veil, launch screen, light status bar', () => {
  assert.match(appEntry, /NotificationBridge\.shared\.install\(\)/);
  assert.match(contentView, /SJ PRICE DESK/);
  assert.match(contentView, /LoadingOverlay/);
  assert.match(contentView, /ProgressView/);
  assert.match(contentView, /#070506|0\.027/);    // shell black
  assert.match(info, /UILaunchScreen/);
  assert.match(info, /UIColorName<\/key>\s*<string>LaunchBackground<\/string>/);
  assert.match(info, /UIImageName<\/key>\s*<string>LaunchLogo<\/string>/);
  const contents = JSON.parse(read('ios/SJPriceDesk/Assets.xcassets/AppIcon.appiconset/Contents.json'));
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
    assert.deepEqual(pngSize(`ios/SJPriceDesk/Assets.xcassets/AppIcon.appiconset/${file}`), [w, h], `${file} size`);
  }
});

test('iOS app collects no data and tracks nothing (privacy manifest)', () => {
  const privacy = read('ios/SJPriceDesk/PrivacyInfo.xcprivacy');
  assert.match(privacy, /NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(privacy, /NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
  assert.match(privacy, /NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
});

test('iOS app ships no self-updater: Apple 2.5.2 forbids downloaded code', () => {
  for (const source of [localSchemeHandler, webView, notificationBridge, contentView, appEntry, pbx]) {
    assert.doesNotMatch(source, /PackageInstaller|REQUEST_INSTALL_PACKAGES|downloadAndInstall|apk/i);
  }
  const readme = read('ios/README.md');
  assert.match(readme, /2\.5\.2/);
  assert.match(readme, /TestFlight/);
  assert.match(readme, /Admin Desk is never/);
});

test('iOS CI workflow is SHA-pinned, builds the Simulator, and checks the bundle', () => {
  const workflow = read('.github/workflows/ios.yml');
  const refs = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(refs.length >= 1, 'workflow should use pinned actions');
  for (const ref of refs) {
    assert.match(ref, /@[0-9a-f]{40}$/, `action ${ref} must be pinned to a 40-char SHA`);
  }
  assert.match(workflow, /xcodebuild/);
  assert.match(workflow, /Release-iphonesimulator/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/);
  // The bundle verification step refuses to pass without the Admin check.
  assert.match(workflow, /www\/admin/);
});

test('iOS project and shared scheme agree, and the project opens on Xcode 15+', () => {
  const blueprint = scheme.match(/BlueprintIdentifier = "([0-9A-F]{24})"/);
  assert.ok(blueprint, 'scheme references a buildable');
  assert.ok(pbx.includes(`${blueprint[1]} /* SJPriceDesk */`), 'scheme blueprint exists in the project');
  assert.match(scheme, /container:SJPriceDesk\.xcodeproj/);
  assert.match(pbx, /objectVersion = 56/);
  assert.match(pbx, /compatibilityVersion = "Xcode 14\.0"/);
  assert.match(pbx, /ENABLE_USER_SCRIPT_SANDBOXING = NO/);
});

test('iOS wrapper README covers build, install paths and the updater omission', () => {
  const readme = read('ios/README.md');
  for (const phrase of ['xcodebuild', 'TestFlight', 'Personal Team', 'Xcode', 'sjpricedesk://local',
                        'live-first', 'offline.html', 'Version.xcconfig', 'macOS']) {
    assert.ok(readme.includes(phrase), `ios/README.md must mention ${phrase}`);
  }
});

test('iOS bundle id matches the Android applicationId, so both wrappers signify one product', () => {
  const gradle = read('android/app/build.gradle');
  const applicationId = gradle.match(/applicationId '([^']+)'/)[1];
  assert.equal(applicationId, APP_ID);
  assert.ok(existsSync(new URL('../ios/SJPriceDesk.xcodeproj/project.pbxproj', import.meta.url)));
});
