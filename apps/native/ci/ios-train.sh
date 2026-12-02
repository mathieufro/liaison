#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-ALv2
#
# The release train's iOS build: archive the app from this tree, stamped by
# train-version.ts, then export it for App Store Connect. Generic: the team,
# the bundle and the signing are the project's own (automatic signing, cloud
# managed distribution through an App Store Connect API key); the operator's
# workflow hands over the key and the stamp in the environment.
#
#   LIAISON_RELEASE_TAG    the server tag (nightly-YYYYMMDD or vX.Y.Z)
#   LIAISON_BUILD_NUMBER   CFBundleVersion (train-version.ts)
#   LIAISON_TRAIN_MODE     export  (default) an IPA on disk, nothing uploaded
#                          upload  the export goes to App Store Connect (TestFlight)
#   LIAISON_TRAIN_OUT      the work directory (archive, DerivedData, IPA); the caller deletes it
#   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH   the API key (a .p8 file), for signing and upload
#   LIAISON_TRAIN_PLAN=1   print the commands instead of running them
#
# The export keeps the stamped number (manageAppVersionAndBuildNumber false):
# App Store Connect would otherwise renumber the upload and the build would no
# longer say which tag it is. Run from the repository root.
set -euo pipefail

: "${LIAISON_RELEASE_TAG:?the server tag}"
: "${LIAISON_BUILD_NUMBER:?the build number (train-version.ts)}"
: "${LIAISON_TRAIN_OUT:?a work directory}"
mode="${LIAISON_TRAIN_MODE:-export}"
case "$mode" in export | upload) ;; *) echo "LIAISON_TRAIN_MODE is '$mode': export or upload" >&2; exit 2 ;; esac
[[ "$LIAISON_RELEASE_TAG" =~ ^(nightly-[0-9]{8}|v[0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "not a train tag: $LIAISON_RELEASE_TAG" >&2; exit 2; }
[[ "$LIAISON_BUILD_NUMBER" =~ ^[0-9]{10}$ ]] || { echo "not a build number: $LIAISON_BUILD_NUMBER" >&2; exit 2; }
: "${ASC_KEY_ID:?the App Store Connect API key id}"
: "${ASC_ISSUER_ID:?the App Store Connect issuer id}"
: "${ASC_KEY_PATH:?the App Store Connect API key file}"

run() {
  if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then printf '%q ' "$@"; printf '\n'; else "$@"; fi
}

out="$LIAISON_TRAIN_OUT"
archive="$out/Liaison.xcarchive"
auth=(-allowProvisioningUpdates
  -authenticationKeyPath "$ASC_KEY_PATH"
  -authenticationKeyID "$ASC_KEY_ID"
  -authenticationKeyIssuerID "$ASC_ISSUER_ID")
run mkdir -p "$out"

run xcodebuild archive \
  -project apps/native/ios/Liaison.xcodeproj \
  -scheme Liaison \
  -configuration Release \
  -destination generic/platform=iOS \
  -archivePath "$archive" \
  -derivedDataPath "$out/DerivedData" \
  -clonedSourcePackagesDirPath "$out/SourcePackages" \
  "${auth[@]}" \
  CURRENT_PROJECT_VERSION="$LIAISON_BUILD_NUMBER" \
  LIAISON_RELEASE_TAG="$LIAISON_RELEASE_TAG" \
  COMPILATION_CACHE_ENABLE_CACHING=NO

# The archive's own checks before anything leaves the machine: the privacy
# manifest covers every required-reason API the binary links, and the stamp is in.
app="$archive/Products/Applications/Liaison.app"
run bun scripts/native-privacy-manifest.ts --binary "$app"
if [ "${LIAISON_TRAIN_PLAN:-}" != 1 ]; then
  for key in CFBundleVersion LiaisonReleaseTag; do
    got="$(/usr/libexec/PlistBuddy -c "Print :$key" "$app/Info.plist")"
    want="$LIAISON_BUILD_NUMBER"; [ "$key" = LiaisonReleaseTag ] && want="$LIAISON_RELEASE_TAG"
    [ "$got" = "$want" ] || { echo "$key is '$got' in the archive, expected '$want'" >&2; exit 1; }
  done
fi

destination=export; [ "$mode" = upload ] && destination=upload
# A nightly is for internal testers only and can never be submitted for review;
# a release build stays submittable (the submission itself is a manual step).
internal="<false/>"; [[ "$LIAISON_RELEASE_TAG" == nightly-* ]] && internal="<true/>"
options="$out/ExportOptions.plist"
plist="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>$destination</string>
<key>signingStyle</key><string>automatic</string>
<key>manageAppVersionAndBuildNumber</key><false/>
<key>uploadSymbols</key><true/>
<key>testFlightInternalTestingOnly</key>$internal
</dict></plist>"
if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then echo "write $options (destination $destination)"; else printf '%s\n' "$plist" > "$options"; fi

run xcodebuild -exportArchive \
  -archivePath "$archive" \
  -exportOptionsPlist "$options" \
  -exportPath "$out/export" \
  "${auth[@]}"
echo "ios-train: $mode done for $LIAISON_RELEASE_TAG (build $LIAISON_BUILD_NUMBER)"
