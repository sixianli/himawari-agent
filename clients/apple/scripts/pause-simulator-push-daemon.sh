#!/usr/bin/env bash
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
paused=""
for _ in $(seq 1 20); do
  paused="$(pgrep -f 'CoreSimulator/.*ApplePushService.framework/apsd' || true)"
  [ -n "$paused" ] && break
  sleep 1
done
if [ -z "$paused" ]; then
  echo "IOS_SIMULATOR_PUSH_DAEMON_NOT_RUNNING"
  exit 0
fi
for pid in $paused; do
  kill -STOP "$pid"
done
echo "IOS_SIMULATOR_PUSH_DAEMON_PAUSED pids=$(echo $paused | tr ' ' ',')"
