#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BASE_REF = 'origin/main';

/**
 * Increments the trailing segment of a dotted version string by +1, keeping its
 * leading zero. After 99 the middle number goes up and the end restarts at 00.
 * Example: "1.1.00" -> "1.1.01", "1.1.09" -> "1.1.10", "1.1.99" -> "1.2.00".
 */
/**
 * Android versionCode for the F-Droid wrapper (android/app/build.gradle) and
 * the iOS build number (ios/Version.xcconfig CURRENT_PROJECT_VERSION):
 * major * 10000 + minor * 100 + patch (patch is always two digits, 00-99, per the
 * +1 rule above), so it stays monotonic across the 1.1.99 -> 1.2.00 rollover.
 */
export function androidVersionCode(version) {
  const match = String(version || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error(`Invalid version "${version}". Expected X.Y.Z format.`);
  return Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
}

export function incrementTrailingVersion(version) {
  const clean = String(version || '').trim().replace(/^v/i, '').replace(/\s+Beta$/i, '');
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid version "${version}". Expected X.Y.Z format ending with an integer.`);
  }
  const [, major, minor, patch] = match;
  if (Number(patch) >= 99) return `${major}.${Number(minor) + 1}.00`;
  return `${major}.${minor}.${String(Number(patch) + 1).padStart(patch.length, '0')}`;
}

function parseSwCacheNumber(swSource, prefix, fileLabel) {
  const re = new RegExp(`const CACHE = '${prefix}(\\d+)';`);
  const match = swSource.match(re);
  if (!match) {
    throw new Error(`Could not find CACHE constant with prefix "${prefix}" in ${fileLabel}`);
  }
  return Number(match[1]);
}

function refExists(rootDir, ref) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: rootDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// The gate and the bumper both read the base here, so they cannot disagree on what "+1" means.
function readVersionsAt(rootDir, ref) {
  const show = (file) => execFileSync('git', ['show', `${ref}:${file}`], { cwd: rootDir, encoding: 'utf8' });
  return {
    version: JSON.parse(show('package.json')).version,
    customerSwCache: parseSwCacheNumber(show('sw.js'), 'sj-price-desk-v', `${ref}:sw.js`),
    adminSwCache: parseSwCacheNumber(show('admin/sw.js'), 'sj-admin-desk-v', `${ref}:admin/sw.js`)
  };
}

/**
 * The version constants live in app.js (the storefront's code) and admin/app.js; the visible
 * badges live in the two pages' markup, plus the Admin Studio that app.js adds on first reveal.
 * A repo that still keeps the constants inline in index.html is read too, so older fixtures
 * and pre-split branches keep verifying.
 */
function hasFile(rootDir, rel) {
  return fs.existsSync(path.join(rootDir, rel));
}

function versionSpanCount(source, attribute) {
  return [...source.matchAll(new RegExp(`<span\\b[^>]*\\b${attribute}\\b[^>]*>([^<]*)<\\/span>`, 'g'))].map((m) => m[1]);
}

/**
 * Verifies that package.json, Customer app (vX.Y.Z), and Admin apps (vX.Y.Z Beta)
 * all share the exact same version in lockstep.
 */
export function verifyRepoVersions(rootDir = DEFAULT_ROOT) {
  const pkgPath = path.join(rootDir, 'package.json');
  const customerHtmlPath = path.join(rootDir, 'index.html');
  const customerJsPath = path.join(rootDir, 'app.js');
  const adminHtmlPath = path.join(rootDir, 'admin', 'index.html');
  const adminJsPath = path.join(rootDir, 'admin', 'app.js');
  const customerSwPath = path.join(rootDir, 'sw.js');
  const adminSwPath = path.join(rootDir, 'admin', 'sw.js');

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(String(pkg.version || ''))) {
    throw new Error(`package.json version "${pkg.version}" must follow X.Y.Z format`);
  }

  const version = pkg.version;
  const normalLabel = `v${version}`;
  const betaLabel = `v${version} Beta`;

  const customerHtml = fs.readFileSync(customerHtmlPath, 'utf8');
  // Storefront code: app.js once it ships as a file, else the inline script in index.html.
  const customerJsIsFile = hasFile(rootDir, 'app.js');
  const customerJs = customerJsIsFile ? fs.readFileSync(customerJsPath, 'utf8') : customerHtml;
  const customerJsLabel = customerJsIsFile ? 'app.js' : 'index.html';
  const adminHtml = fs.readFileSync(adminHtmlPath, 'utf8');
  const adminJs = fs.readFileSync(adminJsPath, 'utf8');
  const customerSw = fs.readFileSync(customerSwPath, 'utf8');
  const adminSw = fs.readFileSync(adminSwPath, 'utf8');

  if (!customerJs.includes(`const APP_VERSION = '${normalLabel}';`)) {
    throw new Error(`${customerJsLabel} APP_VERSION does not match expected '${normalLabel}'`);
  }
  if (!customerJs.includes(`const ADMIN_APP_VERSION = '${betaLabel}';`)) {
    throw new Error(`${customerJsLabel} ADMIN_APP_VERSION does not match expected '${betaLabel}'`);
  }
  if (!adminJs.includes(`const ADMIN_APP_VERSION = '${betaLabel}';`)) {
    throw new Error(`admin/app.js ADMIN_APP_VERSION does not match expected '${betaLabel}'`);
  }

  const customerSpans = [...customerHtml.matchAll(/<span\b[^>]*\bdata-customer-version\b[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
  if (customerSpans.length < 2) {
    throw new Error(`Expected at least 2 [data-customer-version] badges in index.html, found ${customerSpans.length}`);
  }
  for (const val of customerSpans) {
    if (val !== normalLabel) {
      throw new Error(`index.html [data-customer-version] badge has "${val}", expected "${normalLabel}"`);
    }
  }

  // Admin-version badges on the customer side: those in the page, plus the Admin Studio's own
  // badges, which app.js adds to the page only when the owner reveals Admin Mode. When the
  // storefront code is inline (pre-split fixture) every badge is in the page itself.
  const pageAdminSpans = versionSpanCount(customerHtml, 'data-admin-version');
  const suiteAdminSpans = customerJsIsFile ? versionSpanCount(customerJs, 'data-admin-version') : [];
  const inlineAdminSpans = [...pageAdminSpans, ...suiteAdminSpans];
  if (inlineAdminSpans.length < 5) {
    throw new Error(
      `Expected at least 5 [data-admin-version] badges on the customer side ` +
        `(index.html + the Admin Studio in ${customerJsLabel}), found ${inlineAdminSpans.length}`
    );
  }
  for (const val of inlineAdminSpans) {
    if (val !== betaLabel) {
      throw new Error(`[data-admin-version] badge on the customer side has "${val}", expected "${betaLabel}"`);
    }
  }

  const standaloneAdminSpans = [...adminHtml.matchAll(/<span\b[^>]*\bdata-admin-version\b[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
  if (standaloneAdminSpans.length < 6) {
    throw new Error(`Expected at least 6 [data-admin-version] badges in admin/index.html, found ${standaloneAdminSpans.length}`);
  }
  for (const val of standaloneAdminSpans) {
    if (val !== betaLabel) {
      throw new Error(`admin/index.html [data-admin-version] badge has "${val}", expected "${betaLabel}"`);
    }
  }

  const customerSwCache = parseSwCacheNumber(customerSw, 'sj-price-desk-v', 'sw.js');
  const adminSwCache = parseSwCacheNumber(adminSw, 'sj-admin-desk-v', 'admin/sw.js');

  // iOS wrapper (ios/Version.xcconfig), when present. Fixture repos built by
  // the tests have no ios/ tree, so this stays optional.
  let iosVersionCode = null;
  const iosConfigPath = path.join(rootDir, 'ios', 'Version.xcconfig');
  if (hasFile(rootDir, path.join('ios', 'Version.xcconfig'))) {
    const iosConfig = fs.readFileSync(iosConfigPath, 'utf8');
    const marketing = iosConfig.match(/MARKETING_VERSION\s*=\s*([^\s]+)/);
    const build = iosConfig.match(/CURRENT_PROJECT_VERSION\s*=\s*(\d+)/);
    if (!marketing) {
      throw new Error('ios/Version.xcconfig is missing MARKETING_VERSION');
    }
    if (marketing[1] !== version) {
      throw new Error(`ios/Version.xcconfig MARKETING_VERSION "${marketing[1]}" does not match package.json "${version}"`);
    }
    iosVersionCode = androidVersionCode(version);
    if (!build || Number(build[1]) !== iosVersionCode) {
      throw new Error(`ios/Version.xcconfig CURRENT_PROJECT_VERSION "${build ? build[1] : 'missing'}" does not match expected ${iosVersionCode}`);
    }
  }

  return {
    version,
    normalLabel,
    betaLabel,
    customerSwCache,
    adminSwCache,
    iosVersionCode
  };
}

/**
 * Applies a target X.Y.Z version across package.json, Customer views (vX.Y.Z),
 * and Admin views (vX.Y.Z Beta), optionally moving Service Worker cache numbers to
 * swCaches, or by +1 when none are given.
 */
export function applyVersionToRepo(rootDir = DEFAULT_ROOT, targetVersion, { bumpServiceWorkers = true, swCaches = {} } = {}) {
  const cleanVersion = String(targetVersion || '').trim().replace(/^v/i, '').replace(/\s+Beta$/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(cleanVersion)) {
    throw new Error(`Invalid target version "${targetVersion}". Expected X.Y.Z.`);
  }

  const normalLabel = `v${cleanVersion}`;
  const betaLabel = `v${cleanVersion} Beta`;

  // 1. package.json
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const previousVersion = pkg.version;
  pkg.version = cleanVersion;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

  // 2. index.html (version badges) and the storefront code (version constants). The Admin Studio's
  //    own Beta badge lives in app.js, so every [data-admin-version] badge there moves too.
  const customerHtmlPath = path.join(rootDir, 'index.html');
  let customerHtml = fs.readFileSync(customerHtmlPath, 'utf8');
  customerHtml = customerHtml
    .replace(/(<span\b[^>]*\bdata-customer-version\b[^>]*>)[^<]*(<\/span>)/g, `$1${normalLabel}$2`)
    .replace(/(<span\b[^>]*\bdata-admin-version\b[^>]*>)[^<]*(<\/span>)/g, `$1${betaLabel}$2`);
  if (hasFile(rootDir, 'app.js')) {
    fs.writeFileSync(customerHtmlPath, customerHtml, 'utf8');
    const customerJsPath = path.join(rootDir, 'app.js');
    const customerJs = fs.readFileSync(customerJsPath, 'utf8')
      .replace(/const APP_VERSION = 'v[^']+';/, `const APP_VERSION = '${normalLabel}';`)
      .replace(/const ADMIN_APP_VERSION = 'v[^']+ Beta';/, `const ADMIN_APP_VERSION = '${betaLabel}';`)
      .replace(/(<span\b[^>]*\bdata-admin-version\b[^>]*>)[^<]*(<\/span>)/g, `$1${betaLabel}$2`);
    fs.writeFileSync(customerJsPath, customerJs, 'utf8');
  } else {
    customerHtml = customerHtml
      .replace(/const APP_VERSION = 'v[^']+';/, `const APP_VERSION = '${normalLabel}';`)
      .replace(/const ADMIN_APP_VERSION = 'v[^']+ Beta';/, `const ADMIN_APP_VERSION = '${betaLabel}';`);
    fs.writeFileSync(customerHtmlPath, customerHtml, 'utf8');
  }

  // 3. admin/index.html (Standalone Admin Beta version)
  const adminHtmlPath = path.join(rootDir, 'admin', 'index.html');
  let adminHtml = fs.readFileSync(adminHtmlPath, 'utf8');
  adminHtml = adminHtml.replace(/(<span\b[^>]*\bdata-admin-version\b[^>]*>)[^<]*(<\/span>)/g, `$1${betaLabel}$2`);
  fs.writeFileSync(adminHtmlPath, adminHtml, 'utf8');

  // 4. admin/app.js
  const adminJsPath = path.join(rootDir, 'admin', 'app.js');
  let adminJs = fs.readFileSync(adminJsPath, 'utf8');
  adminJs = adminJs.replace(/const ADMIN_APP_VERSION = 'v[^']+ Beta';/, `const ADMIN_APP_VERSION = '${betaLabel}';`);
  fs.writeFileSync(adminJsPath, adminJs, 'utf8');

  // 5. Service Workers (+1 cache version so installed PWAs refresh on update)
  if (bumpServiceWorkers) {
    const customerSwPath = path.join(rootDir, 'sw.js');
    const customerSw = fs.readFileSync(customerSwPath, 'utf8');
    const nextCustomerCache = swCaches.customer ?? parseSwCacheNumber(customerSw, 'sj-price-desk-v', 'sw.js') + 1;
    fs.writeFileSync(
      customerSwPath,
      customerSw.replace(/const CACHE = 'sj-price-desk-v\d+';/, `const CACHE = 'sj-price-desk-v${nextCustomerCache}';`),
      'utf8'
    );

    const adminSwPath = path.join(rootDir, 'admin', 'sw.js');
    const adminSw = fs.readFileSync(adminSwPath, 'utf8');
    const nextAdminCache = swCaches.admin ?? parseSwCacheNumber(adminSw, 'sj-admin-desk-v', 'admin/sw.js') + 1;
    fs.writeFileSync(
      adminSwPath,
      adminSw.replace(/const CACHE = 'sj-admin-desk-v\d+';/, `const CACHE = 'sj-admin-desk-v${nextAdminCache}';`),
      'utf8'
    );
  }

  // 6. Android wrappers (F-Droid) versionName/versionCode, when present.
  // Both the customer :app module and the Admin Desk :admin module are kept in
  // lockstep with package.json so F-Droid auto-updates each on a new release.
  // Fixture repos built by the tests have no android/ tree, so this stays
  // optional here; test/android-fdroid.test.mjs pins the customer wrapper.
  let androidCode = null;
  for (const module of ['app', 'admin']) {
    const androidBuildPath = path.join(rootDir, 'android', module, 'build.gradle');
    let androidBuild = null;
    try {
      androidBuild = fs.readFileSync(androidBuildPath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (androidBuild !== null) {
      androidCode = androidVersionCode(cleanVersion);
      fs.writeFileSync(androidBuildPath, androidBuild
        .replace(/versionCode\s+\d+/, `versionCode ${androidCode}`)
        .replace(/versionName\s+"[^"]*"/, `versionName "${cleanVersion}"`), 'utf8');
    }
  }

  // 7. iOS wrapper version (ios/Version.xcconfig), when present.
  // CFBundleShortVersionString = MARKETING_VERSION, CFBundleVersion =
  // CURRENT_PROJECT_VERSION (same major*10000+minor*100+patch scheme).
  // Fixture repos built by the tests have no ios/ tree, so this stays
  // optional here; test/ios-wrapper.test.mjs pins the real project.
  let iosCode = null;
  const iosConfigPath = path.join(rootDir, 'ios', 'Version.xcconfig');
  let iosConfig = null;
  try {
    iosConfig = fs.readFileSync(iosConfigPath, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (iosConfig !== null) {
    iosCode = androidVersionCode(cleanVersion);
    fs.writeFileSync(iosConfigPath, iosConfig
      .replace(/MARKETING_VERSION\s*=\s*[^\s]+/, `MARKETING_VERSION = ${cleanVersion}`)
      .replace(/CURRENT_PROJECT_VERSION\s*=\s*\d+/, `CURRENT_PROJECT_VERSION = ${iosCode}`), 'utf8');
  }

  const verified = verifyRepoVersions(rootDir);
  return {
    previousVersion,
    androidVersionCode: androidCode,
    iosVersionCode: iosCode,
    ...verified
  };
}

/**
 * Moves the repo to exactly baseRef +1 across all files, however often it runs.
 * Counting from the branch's own version overshoots on a second run, and the gate
 * below accepts nothing but base +1. Without baseRef (no remote, single-branch
 * clone) the branch's own version is all there is to count from.
 */
export function bumpRepoVersion(rootDir = DEFAULT_ROOT, { baseRef = DEFAULT_BASE_REF, ...options } = {}) {
  if (!refExists(rootDir, baseRef)) {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    return applyVersionToRepo(rootDir, incrementTrailingVersion(pkg.version), options);
  }
  const base = readVersionsAt(rootDir, baseRef);
  const applied = applyVersionToRepo(rootDir, incrementTrailingVersion(base.version), {
    ...options,
    swCaches: { customer: base.customerSwCache + 1, admin: base.adminSwCache + 1 }
  });
  return { ...applied, countedFrom: `${baseRef} v${base.version}` };
}

/**
 * Paths that never reach the shipped PWAs, so changing them cannot require a version bump.
 * CI/config/dependency PRs (e.g. Dependabot bumping workflow actions) only touch these.
 */
const NON_SHIPPING_PATTERNS = [
  /^\.github\//,
  /^\.gitignore$/,
  /^\.gitleaks\.toml$/,
  /^LICENSE$/,
  /^[^/]+\.md$/i,
  /^docs\//
];

export function isNonShippingFile(file) {
  return NON_SHIPPING_PATTERNS.some((pattern) => pattern.test(file));
}

/**
 * Verifies that an update branch incremented the version's last number by +1 relative to baseRef.
 * Uncommitted edits to tracked files count, so the answer is the same before and after the commit.
 */
export function checkUpdatedAgainstBase(rootDir = DEFAULT_ROOT, baseRef = DEFAULT_BASE_REF) {
  const current = verifyRepoVersions(rootDir);

  const diffOut = execFileSync('git', ['diff', '--name-only', '--merge-base', baseRef], {
    cwd: rootDir,
    encoding: 'utf8'
  }).trim();
  const changedFiles = diffOut ? diffOut.split('\n').map((s) => s.trim()).filter(Boolean) : [];

  if (changedFiles.length === 0 || changedFiles.every((file) => file.startsWith('catalog/') || isNonShippingFile(file))) {
    return {
      skipped: true,
      reason: changedFiles.length === 0 ? 'No files changed' : 'Only catalog/, CI/config, or docs changed',
      current
    };
  }

  const base = readVersionsAt(rootDir, baseRef);
  const expectedVersion = incrementTrailingVersion(base.version);

  if (current.version !== expectedVersion) {
    const collisionHint =
      current.version === base.version
        ? ` This branch is still on v${current.version}: it either never bumped, or another PR already merged ` +
          `the same bump into ${baseRef}. Merge ${baseRef} into this branch, then run "npm run version:bump" again ` +
          `to land v${expectedVersion}.`
        : ` Run "git fetch origin", then "npm run version:bump": it counts from ${baseRef}, so it lands on ` +
          `v${expectedVersion} even if this branch was bumped more than once.`;
    throw new Error(
      `When updating, version must add 1 at the end: ${baseRef} is v${base.version}, ` +
      `expected v${expectedVersion} (Customer) / v${expectedVersion} Beta (Admin), ` +
      `but found v${current.version}.${collisionHint}`
    );
  }

  if (current.customerSwCache <= base.customerSwCache) {
    const hint =
      current.customerSwCache === base.customerSwCache
        ? ` Another merged PR likely already used this cache number; merge ${baseRef} and run "npm run version:bump".`
        : ' Run "npm run version:bump".';
    throw new Error(
      `Customer Service Worker CACHE (sj-price-desk-v${current.customerSwCache}) must increment above ${baseRef} (v${base.customerSwCache}).${hint}`
    );
  }
  if (current.adminSwCache <= base.adminSwCache) {
    const hint =
      current.adminSwCache === base.adminSwCache
        ? ` Another merged PR likely already used this cache number; merge ${baseRef} and run "npm run version:bump".`
        : ' Run "npm run version:bump".';
    throw new Error(
      `Admin Service Worker CACHE (sj-admin-desk-v${current.adminSwCache}) must increment above ${baseRef} (v${base.adminSwCache}).${hint}`
    );
  }

  return {
    skipped: false,
    baseVersion: base.version,
    current
  };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  const args = process.argv.slice(2);
  try {
    if (args.includes('--verify')) {
      const res = verifyRepoVersions(DEFAULT_ROOT);
      console.log(`Verified versions in sync: Customer ${res.normalLabel} | Admin ${res.betaLabel} (SW: v${res.customerSwCache} / admin v${res.adminSwCache})`);
    } else if (args.includes('--check-updated')) {
      const idx = args.indexOf('--check-updated');
      const baseRef = args[idx + 1] || DEFAULT_BASE_REF;
      // CI names its base, so there a missing ref is an error. The local "npm run check"
      // names none and has to keep working in a copy that has no remote.
      if (!args[idx + 1] && !refExists(DEFAULT_ROOT, baseRef)) {
        console.log(`Version gate skipped: ${baseRef} is not available in this copy. CI still enforces it.`);
        process.exit(0);
      }
      const res = checkUpdatedAgainstBase(DEFAULT_ROOT, baseRef);
      if (res.skipped) {
        console.log(`Version check passed (${res.reason}): ${res.current.normalLabel}`);
      } else {
        console.log(
          `Version update check passed against ${baseRef}: v${res.baseVersion} -> ${res.current.normalLabel} ` +
          `(Admin: ${res.current.betaLabel}, SW: v${res.current.customerSwCache} / admin v${res.current.adminSwCache})`
        );
      }
    } else {
      const res = bumpRepoVersion(DEFAULT_ROOT);
      console.log(
        `Bumped version (+1 over ${res.countedFrom || 'this branch'}): v${res.previousVersion} -> ${res.normalLabel} | Admin: ${res.betaLabel} ` +
        `(SW: sj-price-desk-v${res.customerSwCache}, sj-admin-desk-v${res.adminSwCache})`
      );
    }
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}
