#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app=""
loads="realistic,plain"
runs=2
max_ratio=""
max_worst_ms=""
baseline=""
max_over_baseline=""
max_main_cpu=""
profile=""
out="${TMPDIR:-/tmp}/himawari-scroll-bench"

usage() {
  echo "usage: clients/apple/scripts/scroll-bench.sh --app PATH/Himawari.app [--loads realistic,plain] [--runs N] [--max-ratio MS_PER_S] [--max-worst-ms MS] [--baseline LOAD --max-over-baseline LOAD=MS_PER_S,...] [--max-main-cpu LOAD=MS_PER_S,...] [--profile LOAD] [--out DIR]" >&2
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
    --profile) [ $# -ge 2 ] || usage; profile="$2"; shift 2 ;;
    --out) [ $# -ge 2 ] || usage; out="$2"; shift 2 ;;
    *) usage ;;
  esac
done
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
"$root/scripts/pause-simulator-push-daemon.sh" "$udid"
xcrun simctl install "$udid" "$app"
sleep 20

result="$(xcrun simctl get_app_container "$udid" "$bundle" data)/tmp/himawari-scroll-bench.json"

bench() {
  local load="$1" label="$2" trace="$3"
  rm -f "$result"
  local launched pid recorder=""
  launched="$(xcrun simctl launch --terminate-running-process "$udid" "$bundle" -HimawariScrollBench "$load" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN)"
  pid="${launched##*: }"
  if [ -n "$trace" ]; then
    rm -rf "$trace"
    xcrun xctrace record --template 'Time Profiler' --device "$udid" --attach "$pid" --time-limit 25s --output "$trace" >"$out/xctrace.log" 2>&1 &
    recorder=$!
    ( sleep 180; kill -INT "$recorder" 2>/dev/null; sleep 60; kill -KILL "$recorder" 2>/dev/null ) &
  fi
  local waited=0
  until [ -f "$result" ]; do
    [ "$waited" -lt 300 ] || { echo "SCROLL_BENCH_FAILED $load never wrote its result" >&2; exit 1; }
    sleep 1
    waited=$((waited + 1))
  done
  [ -z "$recorder" ] || wait "$recorder" || true
  cp "$result" "$out/$label.json"
  echo "SCROLL_BENCH_RESULT $label $(cat "$result")"
}

IFS=',' read -r -a chosen <<< "$loads"
for load in "${chosen[@]}"; do
  bench "$load" "$load-warmup" ""
  for run in $(seq 1 "$runs"); do
    bench "$load" "$load-$run" ""
  done
done

if [ -n "$profile" ]; then
  bench "$profile" "$profile-profiled" "$out/$profile.trace"
  if [ -d "$out/$profile.trace" ]; then
    xcrun xctrace export --input "$out/$profile.trace" --xpath '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]' --output "$out/$profile-time-profile.xml" || true
    [ -f "$out/$profile-time-profile.xml" ] && python3 -I "$root/scripts/time-profile-summary.py" "$out/$profile-time-profile.xml" | tee "$out/$profile-time-profile.txt" || true
  else
    echo "SCROLL_BENCH_PROFILE_MISSING xctrace did not write a trace" >&2
    tail -20 "$out/xctrace.log" >&2 || true
  fi
fi

python3 -I - "$out" "$max_ratio" "$max_worst_ms" "$baseline" "$max_over_baseline" "$max_main_cpu" "${chosen[@]}" <<'PY'
import json, os, re, statistics, sys
out, limit, worst_limit, baseline, over_limit, cpu_limits, loads = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], sys.argv[7:]
def caps(option, text):
    found = dict((name, float(value)) for name, value in (pair.split("=") for pair in text.split(",") if pair))
    for name in found:
        if name not in loads:
            print(f"SCROLL_BENCH_FAILED {option} names {name}, which is not in --loads", file=sys.stderr)
            sys.exit(2)
    return found
cpu_caps = caps("--max-main-cpu", cpu_limits)
over_caps = caps("--max-over-baseline", over_limit)
if (baseline or over_caps) and not (baseline in loads and over_caps and baseline not in over_caps):
    print("SCROLL_BENCH_FAILED --baseline and --max-over-baseline go together, and the baseline must be in --loads", file=sys.stderr)
    sys.exit(2)
worst = 0.0
too_slow = []
hitches = {}
too_busy = []
for load in loads:
    rows = []
    measured = re.compile(re.escape(load) + r"-[0-9]+\.json")
    for name in sorted(os.listdir(out)):
        if measured.fullmatch(name):
            with open(os.path.join(out, name)) as handle:
                rows.append(json.load(handle))
    for row in rows:
        if row.get("problem") or not row.get("reachedTop"):
            print(f"SCROLL_BENCH_FAILED {load} did not scroll through: {row.get('problem')}", file=sys.stderr)
            sys.exit(1)
    ratios = sorted(row["all"]["hitchRatioMsPerS"] for row in rows)
    median = round(statistics.median(ratios), 1)
    up = round(statistics.median(row["up"]["hitchRatioMsPerS"] for row in rows), 1)
    frames = sorted(row["all"]["worstFrameMs"] for row in rows)
    worst_frame = round(statistics.median(frames), 1)
    p95 = round(statistics.median(row["all"]["p95FrameMs"] for row in rows), 1)
    cpu = round(statistics.median(row.get("cpu", {}).get("mainCpuMsPerS", 0) for row in rows), 1)
    process_cpu = round(statistics.median(row.get("cpu", {}).get("processCpuMsPerS", 0) for row in rows), 1)
    sizing = round(statistics.median(row.get("cpu", {}).get("cellSizingMsPerS", 0) for row in rows), 1)
    configure = round(statistics.median(row.get("cpu", {}).get("cellConfigureMsPerS", 0) for row in rows), 1)
    layout = round(statistics.median(row.get("cpu", {}).get("cellLayoutMsPerS", 0) for row in rows), 1)
    longest_layout = round(statistics.median(row.get("cpu", {}).get("cellLongestLayoutMs", 0) for row in rows), 1)
    print(f"SCROLL_BENCH_SUMMARY load={load} runs={len(rows)} hitch_ratio_ms_per_s median={median} up_median={up} all={ratios} worst_frame_ms median={worst_frame} all={frames} p95_frame_ms median={p95} main_cpu_ms_per_s median={cpu} process_cpu_ms_per_s median={process_cpu} cell_sizing_ms_per_s median={sizing} cell_configure_ms_per_s median={configure} cell_layout_ms_per_s median={layout} cell_longest_layout_ms median={longest_layout}")
    worst = max(worst, median)
    hitches[load] = median
    if load in cpu_caps and cpu > cpu_caps[load]:
        too_busy.append(f"{load}={cpu}>{cpu_caps[load]}")
    if worst_limit and worst_frame > float(worst_limit):
        too_slow.append(f"{load}={worst_frame}")
if too_slow:
    print(f"SCROLL_BENCH_FAILED the longest frame (median of runs) is above {worst_limit} ms: {' '.join(too_slow)}", file=sys.stderr)
    sys.exit(1)
if too_busy:
    print(f"SCROLL_BENCH_FAILED main-thread CPU (ms per second, median of runs) is above its cap: {' '.join(too_busy)}", file=sys.stderr)
    sys.exit(1)
if baseline:
    above = [f"{load}=+{round(hitches[load] - hitches[baseline], 1)}>{cap}" for load, cap in over_caps.items() if hitches[load] - hitches[baseline] > cap]
    print(f"SCROLL_BENCH_OVER_BASELINE baseline={hitches[baseline]} " + " ".join(f"{load}=+{round(hitches[load] - hitches[baseline], 1)}" for load in loads if load != baseline))
    if above:
        print(f"SCROLL_BENCH_FAILED hitch ratio is too far above the plain list ({baseline}={hitches[baseline]} ms/s) measured on the same machine: {' '.join(above)}", file=sys.stderr)
        sys.exit(1)
if limit and worst > float(limit):
    print(f"SCROLL_BENCH_FAILED median hitch ratio {worst} ms/s is above the limit {limit} ms/s", file=sys.stderr)
    sys.exit(1)
PY
