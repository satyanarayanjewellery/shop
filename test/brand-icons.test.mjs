import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The shop's own artwork, pinned by hash.
//
// The seasonal feature repaints the launcher for seven months a year, and a
// redesign once deleted these files by accident. This test is the fence: the
// original icon may be added to the seasonal set, but it may not be rewritten
// or removed. Changing one of these hashes has to be a deliberate edit here,
// in the same commit, with the shop owner's say-so.
const ORIGINAL_ICON = {
  // the browser and home-screen icons
  'icons/apple-touch-icon.png': 'e2912d09965dad15d0469fc1b579bd1f24492bea572dbd1eb422008e3fc3bf27',
  'icons/icon-192.png': '81428c007288b383fb880a505f7f8e6b01df584ef71176bebe3a4793c7dd6e2a',
  'icons/icon-512.png': 'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0',
  'icons/icon-maskable-512.png': 'cdb78a993a59023615fc9b5e59bf6286d5e7acfb6bec9c241ccd16728b21a965',
  'admin/icons/apple-touch-icon.png': 'ea7e62c493ca07700afb744be7b39eb217146552f59f2e77bed4622f19c69dee',
  'admin/icons/icon-192.png': 'eab0ef1bd17a751cc02ddebbe3bff5ed052334995339dfeb7bc539bc94150e70',
  'admin/icons/icon-512.png': '515b141a4aeb8e2f7a953a7fed01de5541391e2fbe327ddf3209164b1d1d1bc5',
  'admin/icons/icon-maskable-512.png': 'bc8df5574bbd4cefc3441d7e036622493aaa83db085596aeab789a3e62cc0195',
  // the F-Droid listing icon
  'fastlane/metadata/android/en-US/images/icon.png':
    'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0',
  // the launcher artwork the plain months wear
  'android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png':
    'cdb78a993a59023615fc9b5e59bf6286d5e7acfb6bec9c241ccd16728b21a965',
  'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png':
    'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0',
  'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png':
    'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0',
  'android/admin/src/main/res/drawable-nodpi/ic_launcher_foreground.png':
    'cdb78a993a59023615fc9b5e59bf6286d5e7acfb6bec9c241ccd16728b21a965',
  'android/admin/src/main/res/mipmap-xxxhdpi/ic_launcher.png':
    'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0',
  'android/admin/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png':
    'e15adec36e53d8c837645de45a71b76d53baa914f8e49cec41603ea2e54a47b0'
};

test('the shop’s own icon artwork is never rewritten or removed', () => {
  for (const [path, hash] of Object.entries(ORIGINAL_ICON)) {
    let bytes;
    try {
      bytes = readFileSync(new URL(`../${path}`, import.meta.url));
    } catch (error) {
      assert.fail(`${path} is missing — the original icon must stay in the repo`);
    }
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash,
      `${path} was rewritten; the original artwork must stay byte-for-byte`);
  }
});

test('the plain months still wear the original icon, not a repaint', () => {
  const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  for (const app of ['app', 'admin']) {
    const adaptive = read(`android/${app}/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`);
    assert.match(adaptive, /@drawable\/ic_launcher_foreground"/,
      `${app}: the default launcher entry points at the shop's own artwork`);
  }
  // And the painted set never claims the plain foreground's resource name.
  for (const season of ['santa', 'newyear', 'holi', 'utkal', 'raja', 'tricolour', 'diya']) {
    assert.ok(readFileSync(new URL(`../android/app/src/main/res/drawable-nodpi/ic_launcher_foreground_${season}.webp`, import.meta.url)).length > 8000);
  }
});
