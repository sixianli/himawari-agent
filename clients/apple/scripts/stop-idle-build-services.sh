#!/usr/bin/env bash
set -u

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
here="$(cd "$(dirname "$0")" && pwd)"
idle="$("$here/memory-by-process.sh" 400 | awk '$4 ~ /^(SWBBuildService|XCBBuildService|ibtoold|SourceKitService)$/')"
if [ -z "$idle" ]; then
  echo "IOS_IDLE_BUILD_SERVICES_STOPPED count=0 footprint_mb=0 compressed_mb=0"
  exit 0
fi
for pid in $(echo "$idle" | awk '{print $1}'); do
  kill "$pid" 2>/dev/null || true
done
echo "$idle" | awk '{count++; footprint += $2; compressed += $3; names = names (names ? "," : "") $4 ":" $2 "M"} END {printf "IOS_IDLE_BUILD_SERVICES_STOPPED count=%d footprint_mb=%d compressed_mb=%d services=%s\n", count, footprint, compressed, names}'
