#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
"$here/spotlight-off.sh"
"$here/disk-throttle-off.sh"
"$here/block-trust-store-updates.sh"
udid="$("$here/newest-iphone.sh")"
xcrun simctl boot "$udid" 2>/dev/null || true
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "udid=$udid" >>"$GITHUB_OUTPUT"; fi
echo "IOS_SIMULATOR_BOOTING $udid"
