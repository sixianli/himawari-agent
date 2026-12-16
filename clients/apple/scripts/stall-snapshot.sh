#!/usr/bin/env bash
set -u
pid="${1:?process id}"
label="${2:?label}"

field() {
  "$@" 2>/dev/null || echo unknown
}

echo "SNAPSHOT label=$label at=$(date -u '+%Y-%m-%dT%H:%M:%SZ') pid=$pid"
echo "HOST ncpu=$(field sysctl -n hw.ncpu) memsize=$(field sysctl -n hw.memsize) loadavg=$(field sysctl -n vm.loadavg | tr -d '{}' | xargs)"
echo "HOST_MEMORY_FREE_PERCENT $(field sysctl -n kern.memorystatus_level)"
echo "HOST_SWAP $(field sysctl -n vm.swapusage)"
echo "HOST_THERMAL"
pmset -g therm 2>&1 | head -8 | sed 's/^/  /' || true
echo "HOST_VM"
vm_stat 2>/dev/null | grep -E 'Pages (free|active|inactive|wired down|occupied by compressor)|Pageins|Pageouts|Swapouts|Compressions|Decompressions' | sed 's/^/  /' || true
echo "HOST_PROCESSES_BY_MEMORY pid footprint_mb compressed_mb command"
"$(dirname "$0")/memory-by-process.sh" 20 | sed 's/^/  /' || true
echo "HOST_MEMORY_PRESSURE"
memory_pressure 2>&1 | head -25 | sed 's/^/  /' || true
echo "PROCESS $(ps -o pid=,ppid=,state=,%cpu=,time=,etime=,rss= -p "$pid" 2>/dev/null || echo exited)"
echo "PROCESS_THREADS"
ps -M -p "$pid" 2>&1 | head -40 | sed 's/^/  /' || true
top_output="$(top -l 2 -s 1 -n 12 -o cpu -stats pid,command,cpu,state,mem 2>&1 || true)"
echo "TOP_FIRST_SAMPLE"
grep -E '^(Disks|VM|Networks|PhysMem|CPU usage):' <<<"$top_output" | awk '/^Disks:/{n++} n<=1' | sed 's/^/  /' || true
echo "TOP"
awk '/^Processes:/{n++} n>=2' <<<"$top_output" | sed 's/^/  /' || true
echo "HOST_DISK_IO"
iostat -d -c 2 -w 1 2>&1 | sed 's/^/  /' || true
echo "SIMULATORS_BOOTED"
xcrun simctl list devices booted 2>&1 | sed 's/^/  /' || true
echo "END_SNAPSHOT label=$label"
exit 0
