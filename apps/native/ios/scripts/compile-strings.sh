#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Xcode build phase: generates the String Catalogs (Gradle task generateIosStrings, build-logic
# NativeStrings, from apps/native/strings/keys.json and the shared locale JSON) and compiles
# the named ones into the target's bundle, as Xcode does for a catalog in the project.
# The catalogs are never committed, so a fresh clone builds without running anything first.
# Usage: compile-strings.sh <catalog>...   (Localizable, InfoPlist)
# Needs a JDK 21 (JAVA_HOME) and the Android SDK location, like the Kotlin core phase.
set -eu
native="$SRCROOT/.."
for stale in "$SRCROOT/Liaison/Resources/Localizable.xcstrings" "$SRCROOT/Liaison/Resources/InfoPlist.xcstrings"; do
  if [ -e "$stale" ]; then
    echo "error: $stale is a stale generated catalog (the build generates it now): delete it." >&2
    exit 1
  fi
done
(cd "$native" && ./gradlew --quiet --console=plain generateIosStrings)
out="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$out"
for catalog in "$@"; do
  xcrun xcstringstool compile "$native/build/generated/native-strings/ios/$catalog.xcstrings" \
    --output-directory "$out" --serialization-format binary
done
