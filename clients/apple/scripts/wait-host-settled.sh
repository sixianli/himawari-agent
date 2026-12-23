#!/usr/bin/env bash
set -u

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
limit="${HOST_SETTLE_LIMIT_SECONDS:-900}"
quiet_needed="${HOST_SETTLE_QUIET_SAMPLES:-5}"
running_limit="${HOST_SETTLE_RUNNING_LIMIT:-8}"
idle_floor="${HOST_SETTLE_IDLE_FLOOR:-40}"
report_every="${HOST_SETTLE_REPORT_EVERY:-30}"

running_and_disk_waiting_now() {
  ps -A -o stat= | awk '/^R/{running++} /^U/{waiting++} END{print running + 0, waiting + 0}'
}

idle_now() {
  top -l 2 -s 2 -n 0 | grep '^CPU usage' | tail -1 | sed -n 's/.* \([0-9.]*\)% idle.*/\1/p'
}

busiest() {
  top -l 2 -s 2 -n "$1" -o cpu -stats pid,ppid,command,cpu,mem | awk '/^Processes:/{n++} n==2' | sed "s/^/$2 /"
}

"$(dirname "$0")/stop-idle-build-services.sh"
"$(dirname "$0")/memory-by-process.sh" 15 | sed 's/^/IOS_E2E_HOST_MEMORY_BEFORE_SETTLE /'
started=$SECONDS
samples=0
quiet=0
running=0
disk_waiting=0
idle=0
while :; do
  idle="$(idle_now)"
  read -r running disk_waiting <<<"$(running_and_disk_waiting_now)"
  if [ -n "$idle" ] && [ $((running + disk_waiting)) -le "$running_limit" ] && [ "${idle%.*}" -ge "$idle_floor" ]; then
    quiet=$((quiet + 1))
  else
    quiet=0
  fi
  waited=$((SECONDS - started))
  samples=$((samples + 1))
  if [ "$quiet" -eq 0 ] && [ $((samples % report_every)) -eq 0 ]; then
    busiest 5 "IOS_E2E_HOST_WAITING waited_seconds=$waited"
  fi
  if [ "$quiet" -ge "$quiet_needed" ]; then
    echo "IOS_E2E_HOST_SETTLED waited_seconds=$waited running=$running disk_waiting=$disk_waiting cpu_idle_percent=${idle:-unknown}"
    exit 0
  fi
  if [ "$waited" -ge "$limit" ]; then
    echo "IOS_E2E_HOST_NOT_SETTLED waited_seconds=$waited running=$running disk_waiting=$disk_waiting cpu_idle_percent=${idle:-unknown} limit_seconds=$limit; the machine did not go quiet, so a main-thread stall in this run may come from the machine, not the app"
    busiest 10 IOS_E2E_HOST_BUSIEST
    exit 0
  fi
done
