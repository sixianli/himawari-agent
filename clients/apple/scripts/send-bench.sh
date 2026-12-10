#!/usr/bin/env bash
set -euo pipefail

app=""
turns="60,300,600,1500"
out="${TMPDIR:-/tmp}/himawari-send-bench"

usage() {
  echo "usage: clients/apple/scripts/send-bench.sh --app PATH/Himawari.app [--turns 60,300,600,1500] [--out DIR]" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --app) [ $# -ge 2 ] || usage; app="$2"; shift 2 ;;
    --turns) [ $# -ge 2 ] || usage; turns="$2"; shift 2 ;;
    --out) [ $# -ge 2 ] || usage; out="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -d "$app" ] || { echo "SEND_BENCH_FAILED no app at '$app'" >&2; exit 1; }
mkdir -p "$out"

bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")"
runtime="$(xcrun simctl list runtimes available | grep -E '^iOS ' | tail -1 | sed -E 's/.* - (com\.apple\.CoreSimulator\.SimRuntime\.[^ ]+).*/\1/')"
[ -n "$runtime" ] || { echo "SEND_BENCH_FAILED no iOS simulator runtime" >&2; exit 1; }
device_type="$(xcrun simctl list devicetypes | grep -Eo 'com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[0-9]+-Pro\)' | tr -d ')' | sort -t- -k2 -n | tail -1)"
[ -n "$device_type" ] || device_type="$(xcrun simctl list devicetypes | grep -Eo 'com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[^)]+' | tail -1)"
udid="$(xcrun simctl create "Himawari Send Bench" "$device_type" "$runtime")"
cleanup() {
  xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
  xcrun simctl delete "$udid" >/dev/null 2>&1 || true
}
trap cleanup EXIT
echo "SEND_BENCH_DEVICE $device_type $runtime $udid"
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null
"$(dirname "$0")/pause-simulator-push-daemon.sh" "$udid"
xcrun simctl install "$udid" "$app"
sleep 20

result="$(xcrun simctl get_app_container "$udid" "$bundle" data)/tmp/himawari-send-bench.json"

IFS=',' read -r -a chosen <<< "$turns"
for count in "${chosen[@]}"; do
  for run in 1 2; do
    rm -f "$result"
    xcrun simctl launch --terminate-running-process "$udid" "$bundle" -HimawariSendBench "$count" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN >/dev/null
    waited=0
    until [ -f "$result" ]; do
      [ "$waited" -lt 180 ] || { echo "SEND_BENCH_FAILED turns=$count never wrote its result" >&2; exit 1; }
      sleep 1
      waited=$((waited + 1))
    done
    cp "$result" "$out/turns-$count-run-$run.json"
    python3 -I - "$result" <<'PY'
import json, sys
row = json.load(open(sys.argv[1]))
print("SEND_BENCH_RESULT messages={messages} filledBefore={filledBefore:.3f} filledMin={filledMin:.3f} blankSamples={blankSamples}/{samples} distinctCaptures={distinctCaptures} maxBottomGap={maxBottomGap:.1f} minBottomGap={minBottomGap:.1f} worstFrameMs={worstFrameMs} framesOver100ms={framesOver100ms} stallMs={stallMs}".format(**row))
PY
  done
done
