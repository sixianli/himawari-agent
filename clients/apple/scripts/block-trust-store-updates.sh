#!/usr/bin/env bash
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
for host in mesu.apple.com gdmf.apple.com updates.cdn-apple.com appldnld.apple.com valid.apple.com; do
  grep -q " $host$" /etc/hosts || printf '0.0.0.0 %s\n:: %s\n' "$host" "$host" | sudo tee -a /etc/hosts >/dev/null
done
sudo dscacheutil -flushcache
sudo killall -HUP mDNSResponder || true
echo "IOS_E2E_TRUST_STORE_UPDATES_BLOCKED"
