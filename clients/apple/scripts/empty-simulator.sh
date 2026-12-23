#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: empty-simulator.sh <simulator>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
xcrun simctl shutdown "$1" 2>/dev/null || true
xcrun simctl erase "$1"
xcrun simctl boot "$1"
echo "IOS_SIMULATOR_EMPTIED $1"
"$here/suite-machine.sh" "$1"
