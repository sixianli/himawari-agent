#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: suite-build.sh <checkout> <derived data directory>" >&2; exit 2; }
for attempt in 1 2; do
  if xcodebuild build-for-testing \
    -project "$1/clients/apple/App/Himawari.xcodeproj" \
    -scheme Himawari \
    -configuration Debug \
    -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$2" \
    ARCHS="$(uname -m)" \
    ONLY_ACTIVE_ARCH=YES \
    COMPILER_INDEX_STORE_ENABLE=NO \
    CODE_SIGN_STYLE=Manual \
    CODE_SIGN_IDENTITY=- \
    AD_HOC_CODE_SIGNING_ALLOWED=YES \
    DEVELOPMENT_TEAM= \
    PROVISIONING_PROFILE_SPECIFIER= \
    HIMAWARI_APP_GROUP= \
    HIMAWARI_ENTITLEMENTS_SUFFIX=.keychain-only \
    -quiet; then
    echo "IPHONE_SUITE_BUILT attempt=$attempt"
    exit 0
  fi
  echo "IPHONE_SUITE_BUILD_FAILED attempt=$attempt"
done
exit 1
