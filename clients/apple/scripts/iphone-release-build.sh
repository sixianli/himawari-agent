#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: iphone-release-build.sh <checkout> <derived data directory>" >&2; exit 2; }
xcodebuild build \
  -project "$1/clients/apple/App/Himawari.xcodeproj" \
  -scheme Himawari \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$2" \
  COMPILER_INDEX_STORE_ENABLE=NO \
  CODE_SIGNING_ALLOWED=NO \
  -quiet
echo "IPHONE_RELEASE_BUILT"
