#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
project="$repo/clients/apple/App/Himawari.xcodeproj"
work="${HIMAWARI_TESTFLIGHT_WORK:-${RUNNER_TEMP:-$repo/.testflight}}"
archive="$work/Himawari.xcarchive"

need() {
  [ -n "${!1:-}" ] || { echo "TESTFLIGHT_MISSING $1" >&2; exit 2; }
}

server_settings() {
  server=()
  local origin="${HIMAWARI_SERVER_ORIGIN:-}"
  origin="${origin%/}"
  [ -n "$origin" ] || return 0
  case "$origin" in
    https://*) ;;
    *) echo "TESTFLIGHT_BAD_SERVER_ORIGIN HIMAWARI_SERVER_ORIGIN must start with https://" >&2; exit 2 ;;
  esac
  local host="${origin#https://}"
  host="${host%%/*}"
  host="${host%%:*}"
  server=("HIMAWARI_SERVER_ORIGIN=$origin" "HIMAWARI_SERVER_HOST=$host")
}

xcode_archive() {
  server_settings
  rm -rf "$archive"
  xcodebuild archive \
    -project "$project" \
    -scheme Himawari \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$archive" \
    DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
    CODE_SIGN_STYLE=Manual \
    CODE_SIGN_IDENTITY=- \
    AD_HOC_CODE_SIGNING_ALLOWED=YES \
    PROVISIONING_PROFILE_SPECIFIER= \
    HIMAWARI_RELEASE_CHANNEL=testflight \
    CURRENT_PROJECT_VERSION="$HIMAWARI_BUILD_NUMBER" \
    ${server[@]+"${server[@]}"}
}

archive_app() {
  need APPLE_TEAM_ID
  need HIMAWARI_BUILD_NUMBER
  xcode_archive
  check_entitlements
}

write_key() {
  need ASC_KEY_ID
  need ASC_KEY_P8
  key="$work/AuthKey_$ASC_KEY_ID.p8"
  (umask 077; printf '%s\n' "$ASC_KEY_P8" > "$key")
}

cleanup_key() {
  [ -n "${key:-}" ] && rm -f "$key"
}

archive_and_upload() {
  need ASC_ISSUER_ID
  need HIMAWARI_SERVER_ORIGIN
  trap cleanup_key EXIT
  archive_app
  write_key
  export_and_upload
}

check_archive_version() {
  local found
  found="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$archive/Info.plist")"
  [ "$found" = "$HIMAWARI_BUILD_NUMBER" ] || {
    echo "TESTFLIGHT_WRONG_BUILD expected $HIMAWARI_BUILD_NUMBER, archive holds $found" >&2
    exit 1
  }
}

upload_existing_archive() {
  need APPLE_TEAM_ID
  need HIMAWARI_BUILD_NUMBER
  need ASC_ISSUER_ID
  trap cleanup_key EXIT
  check_entitlements
  check_archive_version
  write_key
  export_and_upload
}

check_archive_kind() {
  local apps
  apps="$(ls "$archive/Products/Applications")"
  [ "$apps" = "Himawari.app" ] || {
    echo "TESTFLIGHT_EXTRA_APPS archive must hold only Himawari.app, found: $(echo $apps)" >&2
    exit 1
  }
  /usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:ApplicationPath' "$archive/Info.plist" >/dev/null || {
    echo "TESTFLIGHT_GENERIC_ARCHIVE archive has no ApplicationProperties, so it cannot be exported" >&2
    exit 1
  }
}

check_entitlements() {
  check_archive_kind
  local app="$archive/Products/Applications/Himawari.app"
  [ -d "$app" ] || { echo "TESTFLIGHT_NO_APP $app" >&2; exit 1; }
  while IFS= read -r bundle; do
    echo "TESTFLIGHT_BUNDLE ${bundle#"$archive/"}"
    codesign -d --entitlements - --xml "$bundle" 2>/dev/null | plutil -p - 2>/dev/null || echo "TESTFLIGHT_NO_ENTITLEMENTS"
  done < <(echo "$app"; find "$app" -mindepth 1 \( -name '*.app' -o -name '*.appex' \) -type d)
  local shares_files
  for shares_files in "$app" "$app/PlugIns/HimawariShareExtension.appex" "$app/PlugIns/HimawariSafariExtension.appex"; do
    codesign -d --entitlements - --xml "$shares_files" 2>/dev/null | grep -q "com.apple.security.application-groups" || {
      echo "TESTFLIGHT_ENTITLEMENTS_MISSING $(basename "$shares_files") has no App Group in its signature" >&2
      exit 1
    }
  done
  "$here/check-no-virtual-passkeys.sh" "$app"
}

export_and_upload() {
  local options="$work/ExportOptions.plist"
  cat > "$options" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key>
	<string>app-store-connect</string>
	<key>destination</key>
	<string>upload</string>
	<key>signingStyle</key>
	<string>automatic</string>
	<key>teamID</key>
	<string>$APPLE_TEAM_ID</string>
	<key>manageAppVersionAndBuildNumber</key>
	<false/>
	<key>testFlightInternalTestingOnly</key>
	<true/>
	<key>uploadSymbols</key>
	<true/>
</dict>
</plist>
PLIST
  "$here/retry-export-on-network.sh" 3 60 "$work/export.log" -- \
    xcodebuild -exportArchive \
    -archivePath "$archive" \
    -exportOptionsPlist "$options" \
    -exportPath "$work/export" \
    -allowProvisioningUpdates \
    -authenticationKeyPath "$key" \
    -authenticationKeyID "$ASC_KEY_ID" \
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
}

case "${1:-}" in
  archive) mkdir -p "$work"; archive_app ;;
  upload) mkdir -p "$work"; archive_and_upload ;;
  upload-archive) mkdir -p "$work"; upload_existing_archive ;;
  *) echo "usage: clients/apple/scripts/testflight.sh archive|upload|upload-archive" >&2; exit 2 ;;
esac
