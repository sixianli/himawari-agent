#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 1 ] || [ "$#" -eq 3 ] || { echo "usage: suite-machine.sh <simulator> [<packed build> <derived data directory>]" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
if [ "$#" -eq 3 ] && [ -f "$2" ]; then
  mkdir -p "$3/Build"
  tar -C "$3/Build" -xzf "$2"
fi
xcrun simctl bootstatus "$1" -b
"$here/pause-simulator-push-daemon.sh" "$1"
"$here/wait-host-settled.sh"
