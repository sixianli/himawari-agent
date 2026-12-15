#!/usr/bin/env bash
set -u

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
limit="${HOST_SETTLE_LIMIT_SECONDS:-900}"
quiet_needed="${HOST_SETTLE_QUIET_SAMPLES:-5}"
running_limit="${HOST_SETTLE_RUNNING_LIMIT:-8}"
idle_floor="${HOST_SETTLE_IDLE_FLOOR:-40}"

running_now() {
  ps -A -o stat= | grep -c '^R'
}

idle_now() {
  top -l 2 -s 2 -n 0 | grep '^CPU usage' | tail -1 | sed -n 's/.* \([0-9.]*\)% idle.*/\1/p'
}

started=$SECONDS
quiet=0
running=0
idle=0
while :; do
  idle="$(idle_now)"
  running="$(running_now)"
  if [ -n "$idle" ] && [ "$running" -le "$running_limit" ] && [ "${idle%.*}" -ge "$idle_floor" ]; then
    quiet=$((quiet + 1))
  else
    quiet=0
  fi
  waited=$((SECONDS - started))
  if [ "$quiet" -ge "$quiet_needed" ]; then
    echo "IOS_E2E_HOST_SETTLED waited_seconds=$waited running=$running cpu_idle_percent=${idle:-unknown}"
    exit 0
  fi
  if [ "$waited" -ge "$limit" ]; then
    echo "IOS_E2E_HOST_NOT_SETTLED waited_seconds=$waited running=$running cpu_idle_percent=${idle:-unknown} limit_seconds=$limit; the machine did not go quiet, so a main-thread stall in this run may come from the machine, not the app"
    top -l 2 -s 2 -n 10 -o cpu -stats pid,ppid,command,cpu,mem | awk '/^Processes:/{n++} n==2' | sed 's/^/IOS_E2E_HOST_BUSIEST /'
    exit 0
  fi
done
