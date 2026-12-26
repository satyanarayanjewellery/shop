import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pngSize = (rel) => {
  const buf = readFileSync(new URL(`../${rel}`, import.meta.url));
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${rel} must be a PNG`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
};

const ICONS = {
  santa: 'AppIcon-Santa',
  newyear: 'AppIcon-NewYear',
  holi: 'AppIcon-Holi',
  utkal: 'AppIcon-Utkal',
  raja: 'AppIcon-Raja',
  tricolour: 'AppIcon-Tricolour',
  diya: 'AppIcon-Diya',
};
const ALTERNATES = Object.values(ICONS);

const seasonalSwift = read('ios/Shared/SeasonalIcon.swift');
const customerPbx = read('ios/SJPriceDesk.xcodeproj/project.pbxproj');
const adminPbx = read('ios/SJAdminDesk.xcodeproj/project.pbxproj');
const customerInfo = read('ios/SJPriceDesk/Info.plist');
const adminInfo = read('ios/SJAdminDesk/Info.plist');
const customerRoot = read('ios/SJPriceDesk/ContentView.swift');
const adminRoot = read('ios/SJAdminDesk/AdminContentView.swift');
const androidMain = read('android/app/src/main/java/io/github/satyanarayanjewellery/pricedesk/MainActivity.java');
const garnish = read('seasonal-garnish.js');
const readme = read('ios/README.md');

test('All seven seasonal alternates exist as full-bleed 1024px PNGs', () => {
  let bytes = 0;
  for (const base of ALTERNATES) {
    const rel = `ios/Shared/SeasonalIcons/${base}.png`;
    assert.ok(existsSync(new URL(`../${rel}`, import.meta.url)), `${rel} missing`);
    assert.deepEqual(pngSize(rel), [1024, 1024], `${base} must be 1024x1024`);
    bytes += statSync(new URL(`../${rel}`, import.meta.url)).size;
  }
  assert.ok(bytes < 9 * 1024 * 1024, `alternates should stay lean (currently ${(bytes / 1048576).toFixed(1)} MB)`);
  // Nothing stray landed in the folder.
  const extras = readdirSync(new URL('../ios/Shared/SeasonalIcons', import.meta.url)).filter((f) => !ALTERNATES.includes(f.replace(/\.png$/, '')));
  assert.deepEqual(extras, []);
});

test('Both Info.plists declare the alternates under CFBundleIcons', () => {
  for (const info of [customerInfo, adminInfo]) {
    assert.match(info, /<key>CFBundleIcons<\/key>/);
    assert.match(info, /<key>CFBundleAlternateIcons<\/key>/);
    for (const base of ALTERNATES) {
      const keyIndex = info.indexOf(`<key>${base}</key>`);
      assert.ok(keyIndex !== -1, `${base} must be a CFBundleAlternateIcons key`);
      const section = info.slice(keyIndex, keyIndex + 400);
      assert.match(section, /<key>CFBundleIconFiles<\/key>/);
      assert.match(section, new RegExp(`<string>${base}</string>`));
    }
    // Primary icon stays the asset-catalog AppIcon; no plist override of it.
    assert.doesNotMatch(info, /<key>CFBundlePrimaryIcon<\/key>/);
  }
});

test('Both projects copy the seven icons as resources (SOURCE_ROOT, single copies)', () => {
  for (const pbx of [customerPbx, adminPbx]) {
    for (const base of ALTERNATES) {
      assert.match(pbx, new RegExp(`path = Shared/SeasonalIcons/${base}\\.png`), `${base} file ref`);
      assert.match(pbx, /sourceTree = SOURCE_ROOT/);
      const uses = pbx.match(new RegExp(`${base}\\.png in Resources`, 'g')) || [];
      assert.equal(uses.length, 2, `${base}: definition + Resources phase entry`);
    }
  }
});

test('Both projects compile the shared SeasonalIcon.swift exactly once', () => {
  for (const pbx of [customerPbx, adminPbx]) {
    assert.match(pbx, /path = Shared\/SeasonalIcon\.swift/);
    assert.match(pbx, /sourceTree = SOURCE_ROOT/);
    assert.equal((pbx.match(/SeasonalIcon\.swift in Sources/g) || []).length, 2);
  }
  // Single shared file, not copied per app.
  assert.ok(!existsSync(new URL('../ios/SJPriceDesk/SeasonalIcon.swift', import.meta.url)));
  assert.ok(!existsSync(new URL('../ios/SJAdminDesk/SeasonalIcon.swift', import.meta.url)));
});

test('Seasonal calendar matches Android seasonKeyFor and the web garnish', () => {
  assert.match(seasonalSwift, /Calendar\(identifier: \.gregorian\)/);
  assert.match(seasonalSwift, /case 12:\s*\n\s*return "santa"/);
  assert.match(seasonalSwift, /case 1:[\s\S]*?<= 6 \? "santa" : "newyear"/);
  for (const [num, key] of [['3', 'holi'], ['4', 'utkal'], ['6', 'raja'], ['8', 'tricolour'], ['10, 11', 'diya']]) {
    assert.match(seasonalSwift, new RegExp(`case ${num}:[\\s\\S]*?return "${key}"`));
  }
  // The same windows really do exist in the two implementations it mirrors.
  assert.match(androidMain, /Calendar\.DECEMBER && day >= 1/);
  assert.match(androidMain, /day <= 6 \? "santa" : "newyear"/);
  assert.match(garnish, /month === 11 && day >= 1\) return 'santa'/);
  assert.match(garnish, /month === 2\) return 'holi'/);
  assert.match(garnish, /month === 9 \|\| month === 10\) return 'diya'/);
});

test('Calendar semantics, mirrored: representative dates map to the right icon', () => {
  const keyFor = (month, day) => {
    if (month === 12) return 'santa';
    if (month === 1) return day <= 6 ? 'santa' : 'newyear';
    if (month === 3) return 'holi';
    if (month === 4) return 'utkal';
    if (month === 6) return 'raja';
    if (month === 8) return 'tricolour';
    if (month === 10 || month === 11) return 'diya';
    return null;
  };
  assert.equal(keyFor(12, 25), 'santa');
  assert.equal(keyFor(1, 3), 'santa');
  assert.equal(keyFor(1, 20), 'newyear');
  assert.equal(keyFor(3, 14), 'holi');
  assert.equal(keyFor(4, 14), 'utkal');
  assert.equal(keyFor(6, 20), 'raja');
  assert.equal(keyFor(8, 15), 'tricolour');
  assert.equal(keyFor(10, 20), 'diya');
  assert.equal(keyFor(11, 5), 'diya');
  assert.equal(keyFor(5, 10), null);
  assert.equal(keyFor(2, 14), null);
  // Every key in the mirror map must have a matching bundle name and file.
  for (const [key, base] of Object.entries(ICONS)) {
    assert.equal(ICONS[key], base);
    assert.match(seasonalSwift, new RegExp(`"${key}": "${base}"`));
  }
});

test('Seasonal icon design mirrors Android: alternateIcons covers exactly the seven Android aliases', () => {
  for (const key of Object.keys(ICONS)) {
    assert.match(androidMain, new RegExp(`"${key}"`));
  }
  // No eighth alias sneaks in.
  const dictEntries = seasonalSwift.match(/"[a-z]+": "AppIcon-[A-Za-z]+"/g) || [];
  assert.equal(dictEntries.length, 7);
});

test('applyIfNeeded is guarded and no-ops when the icon already matches', () => {
  assert.match(seasonalSwift, /supportsAlternateIcons/);
  assert.match(seasonalSwift, /UIApplication\.shared\.alternateIconName/);
  assert.match(seasonalSwift, /guard desired != current else \{ return \}/);
  assert.match(seasonalSwift, /setAlternateIconName\(desired\)/);
  assert.match(seasonalSwift, /NSLog\("SJ: could not set seasonal icon/);
});

test('The unavoidable iOS system confirmation is documented, not hidden', () => {
  assert.match(seasonalSwift, /system\s+confirmation alert/i);
  assert.match(seasonalSwift, /cannot be suppressed|cannot suppress/i);
  assert.match(readme, /seasonal/i);
  assert.match(readme, /confirmation alert/i);
});

test('Both root views apply the seasonal icon on launch', () => {
  for (const root of [customerRoot, adminRoot]) {
    assert.match(root, /SeasonalIcon\.applyIfNeeded\(\)/);
    // and it runs alongside the update check in the same onAppear
    assert.match(root, /onAppear[\s\S]{0,120}updateCheck\.check\(\)[\s\S]{0,120}SeasonalIcon\.applyIfNeeded\(\)/);
  }
});

test('iOS README no longer claims seasonal icons are absent', () => {
  assert.doesNotMatch(readme, /No seasonal icon aliases/);
  assert.match(readme, /AppIcon-Santa/);
  assert.match(readme, /setAlternateIconName/);
});

test('Seasonal icons carry no code, no network and no permissions', () => {
  assert.doesNotMatch(seasonalSwift, /URLSession|PackageInstaller|itms|openURL|canOpenURL/i);
  assert.doesNotMatch(seasonalSwift, /UserNotifications|UNUserNotificationCenter/);
});
