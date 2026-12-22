#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: mac-app-and-unit-tests.sh <checkout> <derived data directory>" >&2; exit 2; }
machine="$(uname -m)"
mac=(
  -project "$1/clients/apple/App/Himawari.xcodeproj"
  -scheme HimawariMac
  -configuration Debug
  -destination "platform=macOS,arch=$machine"
  -derivedDataPath "$2"
  ARCHS="$machine"
  ONLY_ACTIVE_ARCH=YES
  COMPILER_INDEX_STORE_ENABLE=NO
  CODE_SIGNING_ALLOWED=NO
)
started=$SECONDS
xcodebuild build-for-testing "${mac[@]}" -quiet
echo "MAC_APP_BUILT seconds=$((SECONDS - started))"
log="$(mktemp)"
started=$SECONDS
status=0
xcodebuild test-without-building "${mac[@]}" >"$log" 2>&1 || status=$?
if [ "$status" -ne 0 ]; then
  grep -E "error:|failed|✘|\*\* TEST" "$log" | head -200 || tail -100 "$log"
  exit "$status"
fi
bundles="$(grep -cE "Test Suite '[A-Za-z]+Tests\.xctest' passed" "$log" || true)"
echo "UNIT_TESTS_PASSED bundles=$bundles seconds=$((SECONDS - started))"
grep -E "Executed [0-9]+ tests|Test run with" "$log" | tail -20
[ "$bundles" -gt 0 ] || { echo "UNIT_TESTS_NONE_RAN" >&2; tail -100 "$log" >&2; exit 1; }
