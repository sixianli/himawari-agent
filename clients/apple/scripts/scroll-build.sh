#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: scroll-build.sh <checkout> <derived data directory>" >&2; exit 2; }
xcodebuild build \
  -project "$1/clients/apple/App/Himawari.xcodeproj" \
  -scheme Himawari \
  -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$2" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  SWIFT_OPTIMIZATION_LEVEL=-O \
  COMPILER_INDEX_STORE_ENABLE=NO \
  CODE_SIGNING_ALLOWED=NO \
  -quiet
