// Play Protect appeal pack generator.
//
// Every Android publish regenerates a ready-to-file appeal pack for the
// version in fdroid/repo/index-v1.json: fresh SHA-256 hashes, file sizes,
// the signing-certificate fingerprint and copy-paste "Additional
// information" texts (<1000 chars) for both apps. When the
// VIRUSTOTAL_API_KEY repository secret is set, the script also uploads the
// two signed APKs to VirusTotal and fills in the real detection result;
// any VirusTotal failure falls back to a manual-upload placeholder and
// never blocks publishing.
//
// What this deliberately does NOT do: submit the Google form. That form
// (support.google.com/googleplay/android-developer/contact/protectappeals)
// requires the owner's Google sign-in and has no public API, so the final
// Submit click stays manual. See docs/PLAY_PROTECT_APPEAL.md.
//
// Usage:
//   node .github/scripts/play-protect-appeal.mjs \
//     [--index fdroid/repo/index-v1.json] [--repo-dir fdroid/repo] \
//     [--out play-protect-appeal-vX.Y.Z.txt]
// Environment: VIRUSTOTAL_API_KEY (optional).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const APPEAL_FORM_URL =
  'https://support.google.com/googleplay/android-developer/contact/protectappeals';
export const VIRUS_TOTAL_UPLOAD_URL = 'https://www.virustotal.com/gui/home/upload';

const APPS = [
  {
    packageName: 'io.github.satyanarayanjewellery.pricedesk',
    appName: 'SJ Price Desk',
    apkPrefix: 'sj-price-desk-',
    wrapperNoun: 'jewellery price desk'
  },
  {
    packageName: 'io.github.satyanarayanjewellery.pricedesk.admin',
    appName: 'SJ Admin Desk',
    apkPrefix: 'sj-price-desk-admin-',
    wrapperNoun: 'shop Admin Desk'
  }
];

export function formatVirusTotalResult(stats) {
  if (!stats) return null;
  if (typeof stats === 'string') return stats;
  const num = (key) => (Number.isFinite(Number(stats[key])) ? Number(stats[key]) : 0);
  const total = Object.values(stats).reduce(
    (sum, value) => sum + (Number.isFinite(Number(value)) ? Number(value) : 0),
    0
  );
  return `${num('malicious')} malicious, ${num('suspicious')} suspicious (${total} engines)`;
}

export function buildPasteText(entry, vtResultText) {
  const result = vtResultText || '<PASTE RESULT>';
  return [
    `False-positive review request: ${entry.appName} (${entry.packageName}) v${entry.versionName}, SHA-256 ${entry.hash}.`,
    `VirusTotal result: ${result}.`,
    `Signing certificate SHA-256: ${entry.signer}.`,
    `Open-source Apache-2.0 app; source and GitHub Actions build at github.com/satyanarayanjewellery/shop tag v${entry.versionName}.`,
    `The app is a WebView wrapper for our own ${entry.wrapperNoun} and declares REQUEST_INSTALL_PACKAGES and UPDATE_PACKAGES_WITHOUT_USER_ACTION only to self-update this same package: it downloads only ${entry.apkPrefix}<version>.apk from our own HTTPS repo, requires the index signer to equal its own certificate and verifies the index SHA-256 before installing, and never installs other apps.`,
    'Please review the package/certificate, not only this one file.'
  ].join(' ');
}

function pickEntry(index, spec) {
  const versions = index?.packages?.[spec.packageName];
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error(`index-v1.json has no packages for ${spec.packageName}`);
  }
  const best = [...versions].sort((a, b) => (b.versionCode || 0) - (a.versionCode || 0))[0];
  const entry = {
    ...spec,
    versionName: String(best.versionName || ''),
    versionCode: best.versionCode,
    apkName: String(best.apkName || ''),
    hash: String(best.hash || '').toLowerCase(),
    signer: String(best.signer || '').toUpperCase(),
    size: best.size
  };
  if (!entry.versionName || !entry.apkName.startsWith(spec.apkPrefix)) {
    throw new Error(`${spec.packageName}: unexpected apkName "${entry.apkName}" for v${entry.versionName}`);
  }
  if (!/^[0-9a-f]{64}$/.test(entry.hash)) {
    throw new Error(`${spec.packageName}: hash is not SHA-256: "${entry.hash}"`);
  }
  if (!/^[0-9A-F]{64}$/.test(entry.signer)) {
    throw new Error(`${spec.packageName}: signer is not a SHA-256 fingerprint: "${entry.signer}"`);
  }
  return entry;
}

export function buildAppealPack(index, { virusTotalResults = {} } = {}) {
  const repoAddress = String(index?.repo?.address || 'https://satyanarayanjewellery.github.io/shop/fdroid/repo').replace(/\/+$/, '');
  const entries = APPS.map((spec) => {
    const entry = pickEntry(index, spec);
    const rawResult = virusTotalResults[entry.hash];
    const vtResultText = formatVirusTotalResult(rawResult);
    return {
      ...entry,
      downloadUrl: `${repoAddress}/${basename(entry.apkName)}`,
      virusTotal: rawResult || null,
      virusTotalText: vtResultText,
      pasteText: buildPasteText(entry, vtResultText)
    };
  });
  const versions = [...new Set(entries.map((e) => e.versionName))];
  const version = versions.length === 1 ? versions[0] : versions.join(' / ');
  const fingerprint = entries[0].signer;

  const blocks = entries.map((entry) => [
    `=== ${entry.appName} ===`,
    `Package: ${entry.packageName}`,
    `Version: ${entry.versionName} (versionCode ${entry.versionCode})`,
    `File: ${entry.apkName}`,
    `Download: ${entry.downloadUrl}`,
    `SHA-256: ${entry.hash}`,
    `Size: ${entry.size} bytes`,
    entry.virusTotalText
      ? `VirusTotal: ${entry.virusTotalText} (uploaded automatically)`
      : `VirusTotal: NOT uploaded automatically - upload this file at ${VIRUS_TOTAL_UPLOAD_URL}, then replace <PASTE RESULT> below with the real result`,
    `--- Paste into the form's "Additional information" (${entry.pasteText.length}/1000 chars) ---`,
    entry.pasteText,
    ''
  ].join('\n'));

  const text = [
    `PLAY PROTECT APPEAL PACK - v${version}`,
    'Generated automatically by .github/scripts/play-protect-appeal.mjs from fdroid/repo/index-v1.json.',
    '',
    'Do this ONLY if Play Protect blocks this new version. First test-install the APK:',
    'no warning = nothing to do. Warning = upload to VirusTotal (if not done below),',
    `then submit one appeal per app at ${APPEAL_FORM_URL} while signed in as the owner.`,
    `Signing certificate SHA-256 (both apps): ${fingerprint}`,
    '',
    ...blocks,
    'Reminders: copy-paste the hash (never retype it); use only the plain-named signed',
    'APKs above, never *-debug.apk; verify the confirmation email if Google sends one;',
    'Google does not reply - it worked if the harmful warning disappears on a later test.'
  ].join('\n');

  return { version, fingerprint, entries, text };
}

// Upload one APK (must be <32MB for the standard VT endpoint, ours are
// ~4MB/1MB) and wait for its analysis, returning last_analysis_stats.
// fetchImpl/sleep are injectable for offline unit tests.
export async function uploadAndScanVirusTotal(filePath, apiKey, {
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollAttempts = 8,
  pollDelayMs = 15000
} = {}) {
  const send = async (url, options) => {
    const response = await fetchImpl(url, { ...options, headers: { ...(options?.headers || {}), 'x-apikey': apiKey } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`VirusTotal ${options?.method || 'GET'} ${url} failed with HTTP ${response.status}: ${JSON.stringify(body).slice(0, 200)}`);
    }
    return body;
  };

  const form = new FormData();
  form.append('file', new Blob([readFileSync(filePath)], { type: 'application/vnd.android.package-archive' }), basename(filePath));
  const upload = await send('https://www.virustotal.com/api/v3/files', { method: 'POST', body: form });
  const analysisId = upload?.data?.id;
  if (!analysisId) throw new Error('VirusTotal upload returned no analysis id');

  let stats = null;
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    const analysis = await send(`https://www.virustotal.com/api/v3/analyses/${encodeURIComponent(analysisId)}`, { method: 'GET' });
    if (analysis?.data?.attributes?.status === 'completed') break;
    if (attempt < pollAttempts - 1) await sleep(pollDelayMs);
  }
  // The files endpoint returns the latest stats even if our poll timed out:
  // by the time the owner files the appeal the scan has finished.
  const hash = upload?.data?.attributes?.sha256;
  if (hash) {
    const file = await send(`https://www.virustotal.com/api/v3/files/${hash}`, { method: 'GET' });
    stats = file?.data?.attributes?.last_analysis_stats || null;
  }
  return stats;
}

async function main(argv) {
  const args = { index: 'fdroid/repo/index-v1.json', repoDir: '', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--index') args.index = argv[++i];
    else if (argv[i] === '--repo-dir') args.repoDir = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  const index = JSON.parse(readFileSync(args.index, 'utf8'));
  const pre = buildAppealPack(index);

  const virusTotalResults = {};
  const apiKey = String(process.env.VIRUSTOTAL_API_KEY || '').trim();
  if (apiKey && args.repoDir) {
    for (const entry of pre.entries) {
      const filePath = join(args.repoDir, basename(entry.apkName));
      if (!existsSync(filePath)) {
        console.error(`::warning::VirusTotal upload skipped, file not found: ${filePath}`);
        continue;
      }
      try {
        const stats = await uploadAndScanVirusTotal(filePath, apiKey);
        if (stats) virusTotalResults[entry.hash] = stats;
      } catch (err) {
        // Never block a publish on VirusTotal: the pack falls back to the
        // manual-upload placeholder and the owner uploads by hand.
        console.error(`::warning::VirusTotal upload failed for ${entry.apkName}: ${err.message} - upload manually before filing`);
      }
    }
  } else if (args.repoDir) {
    console.error('::warning::VIRUSTOTAL_API_KEY is not set - appeal pack uses the manual VirusTotal upload placeholder');
  }

  const pack = buildAppealPack(index, { virusTotalResults });
  const out = args.out || `play-protect-appeal-v${pack.version}.txt`;
  writeFileSync(out, `${pack.text}\n`, 'utf8');
  console.log(`Play Protect appeal pack written to ${out} (v${pack.version})`);
  return pack;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
