#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
project="$repo/clients/apple/App/Himawari.xcodeproj"
work="${HIMAWARI_E2E_WORK:-${RUNNER_TEMP:-$repo/.ios-e2e}}/ios-e2e"
derived="${HIMAWARI_E2E_DERIVED:-$work/DerivedData}"
result="$work/EndToEnd.xcresult"
ready="$work/backend.json"
stop="$work/backend.stop"
log="$work/backend.log"
only="${HIMAWARI_E2E_ONLY:-HimawariUITests/EndToEndTests}"

rm -rf "$work"
mkdir -p "$work"

udid="${HIMAWARI_E2E_SIMULATOR:-}"
if [ -z "$udid" ]; then
  udid="$(xcrun simctl list devices available --json | python3 -c '
import json, re, sys
runtimes = json.load(sys.stdin)["devices"]
def version(key):
    return [int(part) for part in re.findall(r"\d+", key.rsplit(".", 1)[-1])]
ios = sorted((key for key in runtimes if ".SimRuntime.iOS-" in key), key=version)
phones = [device for device in runtimes[ios[-1]] if device["name"].startswith("iPhone")]
print(phones[0]["udid"])
')"
fi
"$here/block-trust-store-updates.sh"

echo "IOS_E2E_SIMULATOR $udid"
xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b
"$here/pause-simulator-push-daemon.sh" "$udid"
paused_at="$(date '+%Y-%m-%d %H:%M:%S')"

signing=(
  CODE_SIGN_STYLE=Manual
  CODE_SIGN_IDENTITY=-
  AD_HOC_CODE_SIGNING_ALLOWED=YES
  DEVELOPMENT_TEAM=
  PROVISIONING_PROFILE_SPECIFIER=
  HIMAWARI_APP_GROUP=
  HIMAWARI_ENTITLEMENTS_SUFFIX=.keychain-only
)

if [ -n "${HIMAWARI_E2E_DERIVED:-}" ]; then
  echo "IOS_E2E_PREBUILT $derived"
elif ! xcodebuild build-for-testing \
  -project "$project" \
  -scheme Himawari \
  -configuration Debug \
  -destination "id=$udid" \
  -derivedDataPath "$derived" \
  "${signing[@]}" >"$work/build.log" 2>&1; then
  grep -E -A3 'error:' "$work/build.log" | head -80 || tail -50 "$work/build.log"
  echo "IOS_E2E_BUILD_FAILED"
  exit 1
fi

cleanup() {
  touch "$stop"
  if [ -n "${timeline_pid:-}" ]; then
    kill "$timeline_pid" 2>/dev/null || true
  fi
  if [ -n "${stall_watch_pid:-}" ]; then
    kill "$stall_watch_pid" 2>/dev/null || true
    pkill -f "log stream .*main thread stuck" 2>/dev/null || true
  fi
  if [ -n "${backend_pid:-}" ]; then
    for _ in $(seq 1 20); do kill -0 "$backend_pid" 2>/dev/null || break; sleep 0.5; done
    kill "$backend_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT

(
  cd "$repo"
  HIMAWARI_IOS_E2E_READY="$ready" HIMAWARI_IOS_E2E_STOP="$stop" \
    node node_modules/vitest/vitest.mjs run --config test/ios-e2e/vitest.config.ts
) >"$log" 2>&1 &
backend_pid=$!

for _ in $(seq 1 240); do
  [ -s "$ready" ] && break
  kill -0 "$backend_pid" 2>/dev/null || { cat "$log"; echo "IOS_E2E_BACKEND_EXITED"; exit 1; }
  sleep 0.5
done
[ -s "$ready" ] || { cat "$log"; echo "IOS_E2E_BACKEND_NOT_READY"; exit 1; }
control="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["control"])' "$ready")"
ca="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["ca"])' "$ready")"
xcrun simctl keychain "$udid" add-root-cert "$ca"
bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$derived/Build/Products/Debug-iphonesimulator/Himawari.app/Info.plist")"
xcrun simctl privacy "$udid" grant motion "$bundle"
echo "IOS_E2E_MOTION_GRANTED $bundle"
echo "IOS_E2E_BACKEND $control"

"$here/stall-snapshot.sh" "$$" start >"$work/load-start.log" 2>&1 || true
"$here/stall-timeline.sh" "$work/load-timeline.log" "$stop" &
timeline_pid=$!

(
  taken=0
  xcrun simctl spawn "$udid" log stream --style compact \
    --predicate 'subsystem BEGINSWITH "win.siyi.himawari" AND category == "main-thread-stall" AND eventMessage BEGINSWITH "main thread stuck"' 2>/dev/null |
    while IFS= read -r line; do
      pid="$(sed -n 's/.*Himawari\[\([0-9]*\):.*/\1/p' <<<"$line")"
      [ -n "$pid" ] && [ "$taken" -lt 5 ] || continue
      taken=$((taken + 1))
      echo "$line" >>"$work/stall-samples.log"
      load="$work/stall-$pid-$taken-load.log"
      sample_started="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
      {
        sample "$pid" 5 -mayDie -file "$work/stall-$pid-$taken.log" >/dev/null 2>&1 \
          || echo "IOS_E2E_STALL_SAMPLE_FAILED pid=$pid" >>"$work/stall-samples.log"
      } &
      sample_job=$!
      "$here/stall-snapshot.sh" "$pid" during >"$load" 2>&1
      wait "$sample_job"
      echo "SAMPLE seconds=5 started=$sample_started ended=$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >>"$load"
      "$here/stall-snapshot.sh" "$pid" after >>"$load" 2>&1
    done
) &
stall_watch_pid=$!

set +e
warm_up_test="testWarmUpTheSimulatorBeforeTheTimedTests"
warmed_at="$paused_at"
warm_status=0
warm_seconds=0
skip_warm_up=()
if [ "$only" = "HimawariUITests/EndToEndTests" ]; then
  warm_started=$SECONDS
  TEST_RUNNER_HIMAWARI_E2E_CONTROL="$control" xcodebuild test-without-building \
    -project "$project" \
    -scheme Himawari \
    -configuration Debug \
    -destination "id=$udid" \
    -derivedDataPath "$derived" \
    -only-testing:"$only/$warm_up_test" \
    -resultBundlePath "$work/WarmUp.xcresult" \
    -test-timeouts-enabled YES \
    -default-test-execution-time-allowance 600 \
    >"$work/warm-up.log" 2>&1
  warm_status=$?
  warm_seconds=$((SECONDS - warm_started))
  warmed_at="$(date '+%Y-%m-%d %H:%M:%S')"
  skip_warm_up=(-skip-testing:"$only/$warm_up_test")
  grep -E 'error:|Test Case .* (passed|failed|skipped)|\*\* TEST|E2E_[A-Z_]+_MS|UI_QUERY_SLOW|UI_WAIT_TIMEOUT' "$work/warm-up.log"
  echo "IOS_E2E_WARMUP seconds=$warm_seconds status=$warm_status"
fi
tests_started=$SECONDS
TEST_RUNNER_HIMAWARI_E2E_CONTROL="$control" xcodebuild test-without-building \
  -project "$project" \
  -scheme Himawari \
  -configuration Debug \
  -destination "id=$udid" \
  -derivedDataPath "$derived" \
  -only-testing:"$only" \
  ${skip_warm_up[@]+"${skip_warm_up[@]}"} \
  -resultBundlePath "$result" \
  -test-timeouts-enabled YES \
  -default-test-execution-time-allowance 300 \
  >"$work/test.log" 2>&1
status=$?
tests_seconds=$((SECONDS - tests_started))
grep -E 'error:|Test Case .* (passed|failed|skipped)|\*\* TEST|E2E_[A-Z_]+_MS|UI_QUERY_SLOW|UI_WAIT_TIMEOUT' "$work/test.log"
log_jobs=()
stall_predicate='process == "Himawari" AND (eventMessage CONTAINS "main thread busy for" OR eventMessage CONTAINS "main thread was busy for" OR eventMessage CONTAINS "Keyboard queue task timeout detected")'
xcrun simctl spawn "$udid" log show --start "$warmed_at" --style compact \
  --predicate "$stall_predicate" \
  >"$work/app.log" 2>&1 &
log_jobs+=($!)
if [ "$warmed_at" != "$paused_at" ]; then
  xcrun simctl spawn "$udid" log show --start "$paused_at" --end "$warmed_at" --style compact \
    --predicate "$stall_predicate" \
    >"$work/app-warm-up.log" 2>&1 &
  log_jobs+=($!)
fi
xcrun simctl spawn "$udid" log show --start "$paused_at" --style compact --info --debug \
  --predicate 'subsystem BEGINSWITH "win.siyi.himawari"' \
  >"$work/app-own.log" 2>&1 &
log_jobs+=($!)
xcrun simctl spawn "$udid" log show --start "$paused_at" --style compact --info \
  --predicate '(process == "Himawari" AND subsystem == "com.apple.network") OR process == "trustd"' \
  >"$work/network.log" 2>&1 &
log_jobs+=($!)
if [ "$status" -ne 0 ]; then
  xcrun simctl spawn "$udid" log show --start "$paused_at" --style compact \
    --predicate 'process == "Himawari" AND (messageType == error OR messageType == fault OR eventMessage CONTAINS[c] "error" OR eventMessage CONTAINS[c] "fail")' \
    >"$work/app-errors.log" 2>&1 &
  log_jobs+=($!)
fi
wait "${log_jobs[@]}"
node "$here/trust-stalls.mjs" "$work/network.log" | tee "$work/trust.txt"
trust=${PIPESTATUS[0]}
peer="$(sed -n 's/^IOS_E2E_TRUST_BUSIEST_PEER pid=\([0-9]*\) .*/\1/p' "$work/trust.txt")"
if [ -n "$peer" ]; then
  echo "IOS_E2E_TRUST_BUSIEST_PEER_PROCESS $(ps -o command= -p "$peer" || echo exited)"
  xcrun simctl spawn "$udid" log show --last 5m --style compact --info --debug \
    --predicate "processID == $peer" >"$work/trust-peer.log" 2>&1 || true
fi
set -e
echo "IOS_E2E_BACKEND_LOG"
grep -E 'IOS_E2E_|Error|error' "$log" | grep -vE 'IOS_E2E_(REQUEST|LIVE_TEXT|CONTROL|STREAM_OPEN) ' | head -120 || true
echo "IOS_E2E_CONTROL_TAIL"
grep -E 'IOS_E2E_(CONTROL|STREAM_OPEN) ' "$log" | tail -60 || true
echo "IOS_E2E_LIVE_TEXT_EVENTS $(grep -c 'IOS_E2E_LIVE_TEXT ' "$log" || true)"
echo "IOS_E2E_APP_STALLS"
grep 'main-thread-stall' "$work/app-own.log" || true
stalled=0
if [ -f "$work/app-warm-up.log" ]; then
  node "$here/main-thread-stalls.mjs" "$work/app-warm-up.log" | sed 's/^/IOS_E2E_WARMUP_PHASE /' || true
fi
node "$here/main-thread-stalls.mjs" "$work/app.log" || stalled=$?
ls "$work"/stall-*[0-9].log 2>/dev/null | sed 's/^/IOS_E2E_STALL_SAMPLE /' || true
echo "IOS_E2E_LOAD_START"
cat "$work/load-start.log" || true
node "$here/stall-diagnosis.mjs" "$work" || true
echo "IOS_E2E_APP_LOG"
tail -60 "$work/app-own.log" || true
echo "IOS_E2E_PHASE_SECONDS warm_up=$warm_seconds tests=$tests_seconds after_tests=$((SECONDS - tests_started - tests_seconds))"
if grep -q "skipped" "$work/test.log" && ! grep -q "passed" "$work/test.log"; then
  echo "IOS_E2E_ALL_SKIPPED the end-to-end tests did not find the backend"
  exit 1
fi
[ "$warm_status" -ne 0 ] && { echo "IOS_E2E_WARMUP_FAILED the warm-up test did not pass: the app did not start and sign in on this simulator"; exit "$warm_status"; }
[ "$status" -ne 0 ] && exit "$status"
[ "$stalled" -ne 0 ] && exit "$stalled"
exit "$trust"
