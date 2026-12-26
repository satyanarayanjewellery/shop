#!/bin/bash
# Sync the customer PWA shell into the built app bundle, mirroring the
# syncWebAssets Gradle task in android/app/build.gradle.
#
# The whitelist below is deliberately the same set as the Android wrapper's:
#   index.html, styles.css, app.js, customer-theme.js, seasonal-garnish.js,
#   legal.html, legal.js, offline.html, offline.js, shop-config.js,
#   manifest.webmanifest, sw.js, icons/, data/chart-history-*.json,
#   catalog/products.json, catalog/statutory-rates.json, catalog/media/
#   (+ fonts/, which the shell loads via styles.css — the Android wrapper is
#   missing it and falls back to system fonts; the iOS wrapper does better).
#
# The Admin Desk is never bundled. Every file the pages load by relative URL
# must be listed: the app serves them from its own sjpricedesk:// origin, so a
# missing app.js or styles.css would mean a blank or unstyled app.
#
# Runs as an Xcode build phase AFTER "Copy Bundle Resources" and BEFORE code
# signing, so the files it adds are covered by the app's signature. SRCROOT,
# TARGET_BUILD_DIR and WRAPPER_NAME (e.g. "SJPriceDesk.app") are set by Xcode.
# Deliberately uses plain cp(1) instead of rsync: macOS 15+ ships openrsync,
# whose glob semantics differ, and the build must behave identically everywhere.

set -euo pipefail

REPO_ROOT="$(cd "$SRCROOT/.." && pwd)"
: "${WRAPPER_NAME:?WRAPPER_NAME is not set — this script must run as an Xcode build phase}"
DEST="${TARGET_BUILD_DIR}/${WRAPPER_NAME}/www"

echo "Syncing web assets: ${REPO_ROOT} -> ${DEST}"
rm -rf "$DEST"
mkdir -p "$DEST"

FILES="
index.html
styles.css
app.js
customer-theme.js
seasonal-garnish.js
legal.html
legal.js
offline.html
offline.js
shop-config.js
manifest.webmanifest
sw.js
data/chart-history-2000.json
data/chart-history-hourly.json
catalog/products.json
catalog/statutory-rates.json
"

DIRS="icons fonts catalog/media"

for rel in $FILES; do
  if [ ! -f "${REPO_ROOT}/${rel}" ]; then
    echo "sync-web-assets: missing source file: ${rel}" >&2
    exit 1
  fi
  mkdir -p "$DEST/$(dirname "$rel")"
  cp "${REPO_ROOT}/${rel}" "$DEST/${rel}"
done

for rel in $DIRS; do
  if [ ! -d "${REPO_ROOT}/${rel}" ]; then
    echo "sync-web-assets: missing source directory: ${rel}" >&2
    exit 1
  fi
  mkdir -p "$DEST/$rel"
  cp -R "${REPO_ROOT}/${rel}/." "$DEST/$rel/"
done

# Fail the build loudly if the app would launch into a broken bundle.
REQUIRED="
index.html
styles.css
app.js
shop-config.js
offline.html
icons/icon-512.png
catalog/products.json
catalog/statutory-rates.json
"
for rel in $REQUIRED; do
  if [ ! -f "$DEST/$rel" ]; then
    echo "sync-web-assets: missing required bundled file: www/$rel" >&2
    exit 1
  fi
done

echo "Web assets synced ($(find "$DEST" -type f | wc -l | tr -d ' ') files)"
