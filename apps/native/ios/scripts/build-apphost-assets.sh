#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Xcode build phase: the add-on container's web assets (apphost/app-host.html, app-host.js,
# app-frame.html; app-host.js carries the frame stylesheet, the web app's own CSS), built from apps/web by `bun scripts/build-app-frame.ts
# --native-host` into the app's bundle. Generated at build time, never committed (Android builds
# the same files with build-logic GenerateAppHostAssets). Bun comes from $BUN, the PATH or
# ~/.bun/bin; without it the build fails and says so.
set -eu
web="$SRCROOT/../../web"
bun="${BUN:-}"
if [ -z "$bun" ]; then
  if command -v bun >/dev/null 2>&1; then bun="$(command -v bun)"
  elif [ -x "$HOME/.bun/bin/bun" ]; then bun="$HOME/.bun/bin/bun"
  else
    echo "error: the add-on container assets need Bun (set BUN or put bun on the PATH)." >&2
    exit 1
  fi
fi
out="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/apphost"
rm -rf "$out"
(cd "$web" && "$bun" scripts/build-app-frame.ts --native-host "$out")
for name in app-host.html app-host.js app-frame.html; do
  if [ ! -f "$out/$name" ]; then
    echo "error: build-app-frame.ts --native-host did not write $name" >&2
    exit 1
  fi
done
