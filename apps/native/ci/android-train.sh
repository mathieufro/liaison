#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-ALv2
#
# The release train's Android build: the store bundle (AAB) of this tree,
# stamped by train-version.ts and signed with the upload key, then handed to
# play-upload.ts. Generic: the operator's workflow hands over the keystore, the
# Play service account and the stamp in the environment.
#
#   LIAISON_RELEASE_TAG    the server tag (nightly-YYYYMMDD or vX.Y.Z)
#   LIAISON_BUILD_NUMBER   versionCode (train-version.ts)
#   LIAISON_TRAIN_MODE     export  (default) a signed AAB on disk, nothing uploaded
#                          upload  the AAB goes to the Play track below
#   LIAISON_PLAY_TRACK     internal (default)
#   LIAISON_PLAY_STATUS    completed (default) or draft (an app never published)
#   LIAISON_ANDROID_UPLOAD_STORE_FILE, _STORE_PASSWORD, _KEY_ALIAS, _KEY_PASSWORD   the upload key
#   LIAISON_PLAY_SERVICE_ACCOUNT_FILE   upload mode: the Play service account key
#   LIAISON_TRAIN_PLAN=1   print the commands instead of running them
# Run from the repository root; JAVA_HOME and ANDROID_HOME set.
set -euo pipefail

: "${LIAISON_RELEASE_TAG:?the server tag}"
: "${LIAISON_BUILD_NUMBER:?the build number (train-version.ts)}"
: "${LIAISON_ANDROID_UPLOAD_STORE_FILE:?the upload keystore}"
mode="${LIAISON_TRAIN_MODE:-export}"
case "$mode" in export | upload) ;; *) echo "LIAISON_TRAIN_MODE is '$mode': export or upload" >&2; exit 2 ;; esac
[[ "$LIAISON_RELEASE_TAG" =~ ^(nightly-[0-9]{8}|v[0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "not a train tag: $LIAISON_RELEASE_TAG" >&2; exit 2; }
[[ "$LIAISON_BUILD_NUMBER" =~ ^[0-9]{10}$ ]] || { echo "not a build number: $LIAISON_BUILD_NUMBER" >&2; exit 2; }

run() {
  if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then printf '%q ' "$@"; printf '\n'; else "$@"; fi
}

run apps/native/gradlew -p apps/native --no-daemon \
  -Pkotlin.compiler.execution.strategy=in-process \
  -Pliaison.versionCode="$LIAISON_BUILD_NUMBER" \
  -Pliaison.releaseTag="$LIAISON_RELEASE_TAG" \
  :android:bundleRelease

aab=apps/native/android/build/outputs/bundle/release/android-release.aab
if [ "${LIAISON_TRAIN_PLAN:-}" != 1 ]; then
  [ -s "$aab" ] || { echo "no bundle at $aab" >&2; exit 1; }
  # An unsigned bundle is refused by Play after the upload; refuse it here.
  jarsigner -verify "$aab" >/dev/null || { echo "$aab is not signed" >&2; exit 1; }
fi

if [ "$mode" = upload ]; then
  run bun apps/native/ci/play-upload.ts \
    --aab "$aab" \
    --package sh.liaison.mobile \
    --track "${LIAISON_PLAY_TRACK:-internal}" \
    --status "${LIAISON_PLAY_STATUS:-completed}" \
    --version-code "$LIAISON_BUILD_NUMBER" \
    --release-name "$LIAISON_RELEASE_TAG"
fi
echo "android-train: $mode done for $LIAISON_RELEASE_TAG (version code $LIAISON_BUILD_NUMBER)"
