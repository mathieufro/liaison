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
#   LIAISON_IOS_SIGNING    automatic (default): Xcode signs, cloud managed distribution
#                          p12: archive unsigned, then ios-sign.ts signs with a distribution
#                          identity and App Store profiles, no keychain involved (a runner
#                          started as a launchd daemon cannot codesign with a WWDR-issued
#                          identity: its codesign never sees the intermediate). Needs
#                          LIAISON_IOS_P12, LIAISON_IOS_P12_PASSWORD_FILE, LIAISON_IOS_PROFILES
#                          (a directory of .mobileprovision), RCODESIGN (default: rcodesign);
#                          the IPA is validated (export) or uploaded (upload) with altool.
#   LIAISON_IOS_EXPORT_COMPLIANCE_PENDING=1   export mode only: a validation failing on the
#                          export compliance code alone (documentation awaiting Apple) passes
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
signing="${LIAISON_IOS_SIGNING:-automatic}"
case "$signing" in automatic | p12) ;; *) echo "LIAISON_IOS_SIGNING is '$signing': automatic or p12" >&2; exit 2 ;; esac
[[ "$LIAISON_RELEASE_TAG" =~ ^(nightly-[0-9]{8}|v[0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "not a train tag: $LIAISON_RELEASE_TAG" >&2; exit 2; }
[[ "$LIAISON_BUILD_NUMBER" =~ ^[0-9]{10}$ ]] || { echo "not a build number: $LIAISON_BUILD_NUMBER" >&2; exit 2; }
: "${ASC_KEY_ID:?the App Store Connect API key id}"
: "${ASC_ISSUER_ID:?the App Store Connect issuer id}"
: "${ASC_KEY_PATH:?the App Store Connect API key file}"
if [ "$signing" = p12 ]; then
  : "${LIAISON_IOS_P12:?the distribution identity (.p12)}"
  : "${LIAISON_IOS_P12_PASSWORD_FILE:?a file holding the .p12 password}"
  : "${LIAISON_IOS_PROFILES:?a directory of App Store provisioning profiles}"
fi

run() {
  if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then printf '%q ' "$@"; printf '\n'; else "$@"; fi
}

out="$LIAISON_TRAIN_OUT"
archive="$out/Liaison.xcarchive"
auth=(-allowProvisioningUpdates
  -authenticationKeyPath "$ASC_KEY_PATH"
  -authenticationKeyID "$ASC_KEY_ID"
  -authenticationKeyIssuerID "$ASC_ISSUER_ID")
# p12 signing archives unsigned; ios-sign.ts signs afterwards.
archive_signing=("${auth[@]}")
[ "$signing" = p12 ] && archive_signing=(CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
run mkdir -p "$out"

run xcodebuild archive \
  -project apps/native/ios/Liaison.xcodeproj \
  -scheme Liaison \
  -configuration Release \
  -destination generic/platform=iOS \
  -archivePath "$archive" \
  -derivedDataPath "$out/DerivedData" \
  -clonedSourcePackagesDirPath "$out/SourcePackages" \
  "${archive_signing[@]}" \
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

if [ "$signing" = p12 ]; then
  # Each embedded bundle's entitlements file, from the same build settings the archive used.
  settings="$out/build-settings.json"
  if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then echo "write $settings (xcodebuild -showBuildSettings -json)"; else
    xcodebuild -showBuildSettings -json -project apps/native/ios/Liaison.xcodeproj -alltargets \
      -configuration Release -sdk iphoneos > "$settings"
  fi
  ipa="$out/export/Liaison.ipa"
  run bun apps/native/ci/ios-sign.ts --archive "$archive" --settings "$settings" \
    --profiles "$LIAISON_IOS_PROFILES" --p12 "$LIAISON_IOS_P12" --p12-password-file "$LIAISON_IOS_P12_PASSWORD_FILE" \
    --rcodesign "${RCODESIGN:-rcodesign}" --out "$ipa"
  # altool finds the key as AuthKey_<id>.p8 in API_PRIVATE_KEYS_DIR. Export mode validates the
  # IPA with App Store Connect (signature, profiles, entitlements) without uploading it.
  # Not set this way: the nightly's internal-only flag (an Xcode export option); the train
  # never adds a nightly to an external group.
  action=--validate-app; [ "$mode" = upload ] && action=--upload-app
  # altool can print "Failed to validate package." and still exit 0: the verdict is its JSON output.
  altool=(env API_PRIVATE_KEYS_DIR="$(dirname "$ASC_KEY_PATH")" xcrun altool "$action" -f "$ipa" -t ios
    --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" --output-format json)
  if [ "${LIAISON_TRAIN_PLAN:-}" = 1 ]; then run "${altool[@]}"; else
    verdict="$out/altool.json"
    rc=0; "${altool[@]}" > "$verdict" 2> "$out/altool.err" || rc=$?
    cat "$out/altool.err" >&2; cat "$verdict"
    if [ "$rc" -ne 0 ] || grep -q '"product-errors"' "$verdict" || ! grep -q '"success-message"' "$verdict"; then
      # While the app's encryption documentation awaits Apple's code (ITSEncryptionExportComplianceCode
      # not in the plist yet), a validation whose ONLY error is "Invalid Export Compliance Code" proves everything else
      # and passes with a warning. Never for an upload: that build could not be submitted.
      only_compliance=$(bun -e 'const j = JSON.parse(await Bun.file(process.argv[1]).text()); const e = j["product-errors"] ?? []; console.log(e.length > 0 && e.every((x) => JSON.stringify(x).includes("Invalid Export Compliance Code")) ? "yes" : "no")' "$verdict" 2>/dev/null || echo no)
      if [ "$mode" = export ] && [ "${LIAISON_IOS_EXPORT_COMPLIANCE_PENDING:-}" = 1 ] && [ "$only_compliance" = yes ]; then
        echo "::warning title=export compliance::validation passed except the export compliance code (pending documentation)"
      else
        echo "ios-train: altool $action failed (exit $rc)" >&2; exit 1
      fi
    fi
  fi
  echo "ios-train: $mode done for $LIAISON_RELEASE_TAG (build $LIAISON_BUILD_NUMBER, p12 signing, altool $action)"
  exit 0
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
