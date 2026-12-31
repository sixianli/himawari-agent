#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 2 ] || [ "$#" -eq 3 ] || { echo "usage: mac-app-and-unit-tests.sh <checkout> <derived data directory> [scheme, HimawariMac when left out]" >&2; exit 2; }
scheme_name="${3:-HimawariMac}"
machine="$(uname -m)"
workspace="$1/clients/apple/App/HimawariMac.xcworkspace"
scheme="$1/clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/$scheme_name.xcscheme"
products="$2/Build/Products"
started=$SECONDS
xcodebuild build-for-testing \
  -workspace "$workspace" \
  -scheme "$scheme_name" \
  -configuration Debug \
  -destination "platform=macOS,arch=$machine" \
  -derivedDataPath "$2" \
  ARCHS="$machine" \
  ONLY_ACTIVE_ARCH=YES \
  COMPILER_INDEX_STORE_ENABLE=NO \
  CODE_SIGNING_ALLOWED=NO \
  -quiet
echo "MAC_APP_BUILT scheme=$scheme_name seconds=$((SECONDS - started))"

wanted="$(sed -n '/<Testables>/,/<\/Testables>/s/^ *BlueprintName = "\([^"]*\)".*/\1/p' "$scheme" | sort -u)"
[ -n "$wanted" ] || { echo "UNIT_TESTS_NONE_LISTED: scheme $scheme_name names no test targets" >&2; exit 1; }
plan="$(find "$products" -maxdepth 1 -name '*.xctestrun' | head -1)"
if [ -z "$plan" ]; then
  echo "UNIT_TESTS_NOT_BUILT: build-for-testing left no .xctestrun file" >&2
  find "$products" -maxdepth 2 >&2
  exit 1
fi
built="$(find "$products" -name '*.xctest')"
missing=""
for name in $wanted; do
  if ! grep -q "$name\.xctest" "$plan" || ! grep -q "/$name\.xctest" <<<"$built"; then
    missing="$missing $name"
  fi
done
if [ -n "$missing" ]; then
  echo "UNIT_TESTS_NOT_BUILT:$missing" >&2
  cat "$plan" >&2
  printf '%s\n' "$built" >&2
  exit 1
fi

log="$(mktemp)"
started=$SECONDS
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
status=0
NSUnbufferedIO=YES TEST_RUNNER_NSUnbufferedIO=YES xcodebuild test-without-building -xctestrun "$plan" -destination "platform=macOS,arch=$machine" -derivedDataPath "$2" >"$log" 2>&1 &
run=$!
limit="${UNIT_TESTS_LIMIT_SECONDS:-360}"
while kill -0 "$run" 2>/dev/null; do
  if [ $((SECONDS - started)) -ge "$limit" ]; then
    echo "UNIT_TESTS_STUCK seconds=$limit: started but never finished:"
    LC_ALL=C awk '
      match($0, /Test .+ started\.$/) { name = substr($0, RSTART, RLENGTH - 9); if (name !~ /^Test (run|case passing)/) open[name] = 1 }
      match($0, /Test .+ (passed|failed) (after |[(])/) { name = substr($0, RSTART, RLENGTH); sub(/( with [0-9]+ test cases?)? (passed|failed) (after |[(])$/, "", name); delete open[name] }
      END { for (name in open) print "  " name }
    ' "$log" | sort
    for hung in $(pgrep -x xctest || true); do
      sample "$hung" 2 -file "$2/unit-tests-stuck-$hung.txt" >/dev/null 2>&1 || true
      sed -E 's/^[ +!:|]+//' "$2/unit-tests-stuck-$hung.txt" | awk '/Thread_/ { main = /main-thread/ } main || /Thread_|Himawari|Vision/' | cut -c1-220 | head -400 || true
      kill -9 "$hung" 2>/dev/null || true
    done
    kill -9 "$run" 2>/dev/null || true
    wait "$run" 2>/dev/null || true
    tail -40 "$log"
    exit 1
  fi
  sleep 0.5
done
wait "$run" || status=$?
if [ "$status" -ne 0 ]; then
  grep -E "error:|failed|✘|\*\* TEST|^Restarting after" "$log" | head -200 || true
  grep -E "✘|^↳ |UNIT_TEST_DETAIL" "$log" | grep -vE "^↳ (Testing Library|Target Platform)" | head -400 || true
  tail -60 "$log"
  node "$1/clients/apple/scripts/app-crashes.mjs" --unit-tests --since "$since" --wait 20 --out "$2/unit-test-crashes" || true
  exit "$status"
fi
swift_runs="$(sed -nE 's/^.*Test run with ([0-9]+) tests? .* passed after .*$/\1/p' "$log")"
xctest_runs="$(grep -A1 -E "Test Suite '[A-Za-z]+Tests\.xctest' passed" "$log" | sed -nE 's/^.*Executed ([0-9]+) tests?.*$/\1/p' || true)"
sum() { awk '{ total += $1 } END { print total + 0 }' <<<"$1"; }
ran="$(grep -c . <<<"$swift_runs" || true)"
if [ "$ran" -lt "$(wc -w <<<"$wanted")" ] || [ "$(($(sum "$swift_runs") + $(sum "$xctest_runs")))" -eq 0 ]; then
  echo "UNIT_TESTS_NONE_RAN: $ran of $(wc -w <<<"$wanted" | tr -d ' ') test bundles reported a result" >&2
  tail -100 "$log" >&2
  exit 1
fi
echo "UNIT_TESTS_PASSED bundles=$ran swift_testing=$(sum "$swift_runs") xctest=$(sum "$xctest_runs") seconds=$((SECONDS - started))"
