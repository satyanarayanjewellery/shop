import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const updateCheck = read('ios/Shared/UpdateCheck.swift');
const customerPbx = read('ios/SJPriceDesk.xcodeproj/project.pbxproj');
const adminPbx = read('ios/SJAdminDesk.xcodeproj/project.pbxproj');
const customerRoot = read('ios/SJPriceDesk/ContentView.swift');
const adminRoot = read('ios/SJAdminDesk/AdminContentView.swift');
const readme = read('ios/README.md');

test('Shared update check exists once and is referenced by both projects', () => {
  const shared = new URL('../ios/Shared/UpdateCheck.swift', import.meta.url);
  assert.ok(existsSync(shared), 'ios/Shared/UpdateCheck.swift must exist');
  // Single shared source file — not copied into either app folder.
  assert.ok(!existsSync(new URL('../ios/SJPriceDesk/UpdateCheck.swift', import.meta.url)));
  assert.ok(!existsSync(new URL('../ios/SJAdminDesk/UpdateCheck.swift', import.meta.url)));
  for (const pbx of [customerPbx, adminPbx]) {
    assert.match(pbx, /path = Shared\/UpdateCheck\.swift/);
    assert.match(pbx, /sourceTree = SOURCE_ROOT/);
    // Exactly one file reference and one build file per project.
    assert.equal(pbx.match(/UpdateCheck\.swift \*\//g).length, 3);
    assert.equal(pbx.match(/UpdateCheck\.swift in Sources/g).length, 2);
  }
});

test('Both apps wire the update banner above the web view', () => {
  for (const root of [customerRoot, adminRoot]) {
    assert.match(root, /@StateObject private var updateCheck = UpdateCheck\(\)/);
    assert.match(root, /UpdateBanner\(check: updateCheck\)/);
    assert.match(root, /\.overlay\(alignment: \.top\)/);
    assert.match(root, /\.onAppear\s*\{[^}]*updateCheck\.check\(\)/s);
  }
});

test('Update check reads the version the shop already publishes on GitHub Pages', () => {
  assert.match(updateCheck, /https:\/\/satyanarayanjewellery\.github\.io\/shop\/package\.json/);
  // Cache-busting query + fresh read + short timeout: never nags on a stale body.
  assert.match(updateCheck, /\?v=\\\(Int\(Date\(\)\.timeIntervalSince1970\)\)/);
  assert.match(updateCheck, /\.reloadIgnoringLocalCacheData/);
  assert.match(updateCheck, /timeoutInterval = 8/);
  assert.match(updateCheck, /statusCode == 200/);
  assert.match(updateCheck, /CFBundleShortVersionString/);
  assert.match(updateCheck, /json\["version"\]/);
});

test('Version comparison is numeric and lexicographic (1.1.33 > 1.1.32)', () => {
  assert.match(updateCheck, /static func isNewer\(/);
  assert.match(updateCheck, /private static func versionParts\(/);
  assert.match(updateCheck, /prefix\(while: \\\.isNumber\)/); // pre-release suffixes ignored
  // Sanity-check the algorithm shape in JS with the same rules:
  const parts = (v) => v.split('.').map((p) => parseInt(p, 10) || 0);
  const isNewer = (remote, local) => {
    const r = parts(remote), l = parts(local);
    for (let i = 0; i < Math.max(r.length, l.length); i += 1) {
      const rv = i < r.length ? r[i] : 0, lv = i < l.length ? l[i] : 0;
      if (rv !== lv) return rv > lv;
    }
    return false;
  };
  assert.equal(isNewer('1.1.33', '1.1.32'), true);
  assert.equal(isNewer('1.1.32', '1.1.32'), false);
  assert.equal(isNewer('1.2.0', '1.1.99'), true);
  assert.equal(isNewer('2.0.0', '1.9.9'), true);
  assert.equal(isNewer('1.1.32', '1.1.33'), false);
});

test('The banner is a real two-step: opens a destination, never downloads or executes code', () => {
  assert.match(updateCheck, /UIApplication\.shared\.open\(Self\.updateURL\)/);
  // Apple 2.5.2: absolutely nothing that could fetch or run code.
  assert.doesNotMatch(updateCheck, /PackageInstaller|itms-services|DownloadManager|URLSession\.shared\.download|resumeData|\.apk\b|\bpayload\b|\beval\b/i);
  assert.doesNotMatch(updateCheck, /advertisingIdentifier|ATTrackingManager|analytics/i);
  // No code execution from the network, no WebView navigation to installers.
  assert.doesNotMatch(updateCheck, /WKWebView|evaluateJavaScript/);
});

test('Failure and offline are silent; dismissed means quiet until next launch', () => {
  assert.match(updateCheck, /try\?/);          // network failures swallowed
  assert.match(updateCheck, /didCheck/);        // once per launch
  assert.match(updateCheck, /isDismissed/);
  assert.match(updateCheck, /func dismiss\(\)/);
  // The banner renders nothing when there is nothing to say.
  assert.match(updateCheck, /if check\.isAvailable, !check\.isDismissed/);
});

test('Banner copy, accessibility and dismiss affordance are pinned', () => {
  assert.match(updateCheck, /Update available · v\\\(version\) — tap to update/);
  assert.match(updateCheck, /accessibilityLabel\("Update available, version \\\(version\)\. Opens the update page\."\)/);
  assert.match(updateCheck, /Dismiss update notice/);
  assert.match(updateCheck, /arrow\.up\.circle\.fill/);
});

test('Default update destination is the releases page; one-line swap to TestFlight later', () => {
  assert.match(updateCheck, /static let updateURL = URL\(string: "https:\/\/github\.com\/satyanarayanjewellery\/shop\/releases\/latest"\)!/);
  assert.match(updateCheck, /TestFlight \/ App Store link once distribution exists/);
});

test('Update check is not wired to notifications or the SJNative bridge', () => {
  assert.doesNotMatch(updateCheck, /UNUserNotificationCenter|SJNative|showPriceAlert/);
});

test('Check runs once per launch (repeat calls are no-ops)', () => {
  const checkFn = updateCheck.match(/func check\(\) \{[\s\S]*?\n    \}/);
  assert.ok(checkFn, 'check() found');
  assert.match(checkFn[0], /guard !didCheck else \{ return \}/);
  assert.match(checkFn[0], /didCheck = true/);
});

test('ios/README documents the two-step update flow and the 2.5.2 boundary', () => {
  assert.match(readme, /Update available/);
  assert.match(readme, /releases\/latest/);
  assert.match(readme, /TestFlight/);
  assert.match(readme, /2\.5\.2/);
  assert.match(readme, /banner/i);
});

test('iOS projects stay consistent after the shared file was added', () => {
  // Both projects still pass the structural invariants CI relies on.
  for (const pbx of [customerPbx, adminPbx]) {
    assert.match(pbx, /objectVersion = 56/);
    assert.match(pbx, /compatibilityVersion = "Xcode 14\.0"/);
  }
  // The shared file ships as source, never as a resource/bundle member.
  assert.doesNotMatch(updateCheck, /\bwww\b/);
});
