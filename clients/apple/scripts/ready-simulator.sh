#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
"$here/spotlight-off.sh"
"$here/disk-throttle-off.sh"
"$here/block-trust-store-updates.sh"
udid="$(xcrun simctl list devices available --json | python3 -c '
import json, re, sys
runtimes = json.load(sys.stdin)["devices"]
def version(key):
    return [int(part) for part in re.findall(r"\d+", key.rsplit(".", 1)[-1])]
ios = sorted((key for key in runtimes if ".SimRuntime.iOS-" in key), key=version)
phones = [device for device in runtimes[ios[-1]] if device["name"].startswith("iPhone")]
print(phones[0]["udid"])
')"
xcrun simctl boot "$udid" 2>/dev/null || true
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "udid=$udid" >>"$GITHUB_OUTPUT"; fi
echo "IOS_SIMULATOR_BOOTING $udid"
