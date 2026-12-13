import json, os, re, statistics, sys
out, limit, worst_limit, baseline, over_limit, cpu_limits, count_limits, loads = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], sys.argv[7], sys.argv[8:]
def caps(option, text):
    found = dict((name, float(value)) for name, value in (pair.split("=") for pair in text.split(",") if pair))
    for name in found:
        if name not in loads:
            print(f"SCROLL_BENCH_FAILED {option} names {name}, which is not in --loads", file=sys.stderr)
            sys.exit(2)
    return found
cpu_caps = caps("--max-main-cpu", cpu_limits)
count_caps = {}
for pair in (pair for pair in count_limits.split(",") if pair):
    target, value = pair.split("=")
    load, _, field = target.partition(".")
    if load not in loads or not field:
        print(f"SCROLL_BENCH_FAILED --max-count names {target}, which is not LOAD.FIELD with LOAD in --loads", file=sys.stderr)
        sys.exit(2)
    count_caps.setdefault(load, {})[field] = int(value)
over_count = []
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
    for field, cap in count_caps.get(load, {}).items():
        counted = [row.get("cpu", {}).get(field) for row in rows]
        print(f"SCROLL_BENCH_COUNT load={load} {field} all={counted} cap={cap}")
        if not rows or any(value is None or value > cap for value in counted):
            over_count.append(f"{load}.{field}={counted}>{cap}")
    worst = max(worst, median)
    hitches[load] = median
    if load in cpu_caps and cpu > cpu_caps[load]:
        too_busy.append(f"{load}={cpu}>{cpu_caps[load]}")
    if worst_limit and worst_frame > float(worst_limit):
        too_slow.append(f"{load}={worst_frame}")
if over_count:
    print(f"SCROLL_BENCH_FAILED a counted cause of jank is above its cap in at least one run (a missing count fails too): {' '.join(over_count)}", file=sys.stderr)
    sys.exit(1)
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