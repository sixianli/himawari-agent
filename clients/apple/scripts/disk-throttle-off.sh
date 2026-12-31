#!/usr/bin/env bash
set -u

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
limit=debug.lowpri_throttle_enabled
before="$(sysctl -n "$limit" 2>&1)"
sudo sysctl "$limit=0" >/dev/null 2>&1
after="$(sysctl -n "$limit" 2>&1)"
echo "IOS_DISK_THROTTLE_OFF before=$before after=$after"
[ "$after" = 0 ] || {
  echo "IOS_DISK_THROTTLE_STILL_ON macOS would hold back the disk reads of everything this job starts (I-261227-vok9)"
  exit 1
}
