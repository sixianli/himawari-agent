#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: pause-simulator-push-daemon.sh <simulator udid>" >&2; exit 2; }
[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
udid="$1"
paused=""
for _ in $(seq 1 20); do
  launchd="$(pgrep -f "launchd_sim .*$udid" | head -1 || true)"
  [ -n "$launchd" ] && paused="$(pgrep -P "$launchd" -f 'ApplePushService.framework/apsd' || true)"
  [ -n "$paused" ] && break
  sleep 1
done
if [ -z "$paused" ]; then
  echo "IOS_SIMULATOR_PUSH_DAEMON_NOT_RUNNING udid=$udid"
  exit 0
fi
for pid in $paused; do
  kill -STOP "$pid"
done
echo "IOS_SIMULATOR_PUSH_DAEMON_PAUSED udid=$udid pids=$(echo $paused | tr ' ' ',')"
