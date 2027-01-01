#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app=""
loads="realistic,plain"
all_loads="baseline,realistic,realistic-systemfont,plain,plain-systemfont,long,table,code,sheet-memory,sheet-memory-alone,sheet-models,sheet-models-alone,sheet-her,sheet-her-alone,sheet-list-alone,sheet-models-still,sheet-her-still,sheet-stack,sheet-memory-still,idle-realistic,idle-realistic-still,idle-answering,idle-background"
runs=2
max_ratio=""
max_worst_ms=""
baseline=""
max_over_baseline=""
max_main_cpu=""
max_count=""
profile=""
out="${TMPDIR:-/tmp}/himawari-scroll-bench"

usage() {
  echo "usage: clients/apple/scripts/scroll-bench.sh --app PATH/Himawari.app [--loads realistic,plain|all] [--runs N] [--max-ratio MS_PER_S] [--max-worst-ms MS] [--baseline LOAD --max-over-baseline LOAD=MS_PER_S,...] [--max-main-cpu LOAD=MS_PER_S,...] [--max-count LOAD.FIELD=N,...] [--profile LOAD] [--out DIR]" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --app) [ $# -ge 2 ] || usage; app="$2"; shift 2 ;;
    --loads) [ $# -ge 2 ] || usage; loads="$2"; shift 2 ;;
    --runs) [ $# -ge 2 ] || usage; runs="$2"; shift 2 ;;
    --max-ratio) [ $# -ge 2 ] || usage; max_ratio="$2"; shift 2 ;;
    --max-worst-ms) [ $# -ge 2 ] || usage; max_worst_ms="$2"; shift 2 ;;
    --baseline) [ $# -ge 2 ] || usage; baseline="$2"; shift 2 ;;
    --max-over-baseline) [ $# -ge 2 ] || usage; max_over_baseline="$2"; shift 2 ;;
    --max-main-cpu) [ $# -ge 2 ] || usage; max_main_cpu="$2"; shift 2 ;;
    --max-count) [ $# -ge 2 ] || usage; max_count="$2"; shift 2 ;;
    --profile) [ $# -ge 2 ] || usage; profile="$2"; shift 2 ;;
    --out) [ $# -ge 2 ] || usage; out="$2"; shift 2 ;;
    *) usage ;;
  esac
done
if [ "$loads" = all ]; then loads="$all_loads"; fi
[ -d "$app" ] || { echo "SCROLL_BENCH_FAILED no app at '$app'" >&2; exit 1; }
mkdir -p "$out"

bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")"
runtime="$(xcrun simctl list runtimes available | grep -E '^iOS ' | tail -1 | sed -E 's/.* - (com\.apple\.CoreSimulator\.SimRuntime\.[^ ]+).*/\1/')"
[ -n "$runtime" ] || { echo "SCROLL_BENCH_FAILED no iOS simulator runtime" >&2; exit 1; }
device_type="$(xcrun simctl list devicetypes | grep -Eo 'com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[0-9]+-Pro\)' | tr -d ')' | sort -t- -k2 -n | tail -1)"
[ -n "$device_type" ] || device_type="$(xcrun simctl list devicetypes | grep -Eo 'com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[^)]+' | tail -1)"
udid="$(xcrun simctl create "Himawari Scroll Bench" "$device_type" "$runtime")"
cleanup() {
  xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
  xcrun simctl delete "$udid" >/dev/null 2>&1 || true
}
trap cleanup EXIT
echo "SCROLL_BENCH_DEVICE $device_type $runtime $udid"
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null
xcrun simctl install "$udid" "$app"
sleep 20

result="$(xcrun simctl get_app_container "$udid" "$bundle" data)/tmp/himawari-scroll-bench.json"
started="$(dirname "$result")/himawari-scroll-bench.started"
sampled="$(dirname "$result")/himawari-scroll-bench.sampled"

bench() {
  local load="$1" label="$2" trace="$3"
  rm -f "$result" "$started" "$sampled"
  local launched pid seconds=0
  [ -z "$trace" ] || seconds=40
  launched="$(xcrun simctl launch --terminate-running-process "$udid" "$bundle" -HimawariScrollBench "$load" -HimawariScrollSeconds "$seconds" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN)"
  pid="${launched##*: }"
  if [ -n "$trace" ]; then
    rm -f "$trace"
    local until=$((SECONDS + 180))
    while [ ! -f "$started" ] && [ ! -f "$result" ] && [ "$SECONDS" -lt "$until" ]; do sleep 0.2; done
    /usr/bin/sample "$pid" 20 1 -mayDie -file "$trace" >"$out/sample.log" 2>&1 || true
    touch "$sampled"
  fi
  local waited=0
  until [ -f "$result" ]; do
    [ "$waited" -lt 300 ] || { echo "SCROLL_BENCH_FAILED $load never wrote its result" >&2; exit 1; }
    sleep 1
    waited=$((waited + 1))
  done
  cp "$result" "$out/$label.json"
  echo "SCROLL_BENCH_RESULT $label $(cat "$result")"
}

IFS=',' read -r -a chosen <<< "$loads"
for load in "${chosen[@]}"; do
  bench "$load" "$load-warmup" ""
done
for run in $(seq 1 "$runs"); do
  for load in "${chosen[@]}"; do
    bench "$load" "$load-$run" ""
  done
done

IFS=',' read -r -a profiles <<< "$profile"
for load in ${profiles[@]+"${profiles[@]}"}; do
  bench "$load" "$load-profiled" "$out/$load-sample.txt"
  if [ -s "$out/$load-sample.txt" ]; then
    python3 -I "$root/scripts/sample-summary.py" "$out/$load-sample.txt" | tee "$out/$load-profile-summary.txt" || true
  else
    echo "SCROLL_BENCH_PROFILE_MISSING sample did not write a call graph" >&2
    tail -20 "$out/sample.log" >&2 || true
  fi
done

python3 -I "$root/scripts/scroll-gate.py" "$out" "$max_ratio" "$max_worst_ms" "$baseline" "$max_over_baseline" "$max_main_cpu" "$max_count" "${chosen[@]}"
