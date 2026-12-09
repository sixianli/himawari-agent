#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: retry-export-on-network.sh <attempts> <wait-seconds> <log> -- <command...>" >&2
  exit 2
}

[ "$#" -ge 5 ] && [ "$4" = "--" ] || usage
attempts="$1"
wait_seconds="$2"
log="$3"
shift 4

network_failure() {
  grep -qE 'NSURLErrorDomain|The network connection was lost|The Internet connection appears to be offline|The request timed out|Could not connect to the server|A server with the specified hostname could not be found' "$1"
}

attempt=1
while :; do
  if "$@" 2>&1 | tee "$log"; then
    exit 0
  fi
  if ! network_failure "$log"; then
    echo "TESTFLIGHT_EXPORT_FAILED attempt=$attempt reason=not-network" >&2
    exit 1
  fi
  if [ "$attempt" -ge "$attempts" ]; then
    echo "TESTFLIGHT_EXPORT_FAILED attempt=$attempt reason=network-retries-used-up" >&2
    exit 1
  fi
  echo "TESTFLIGHT_EXPORT_RETRY attempt=$attempt reason=network wait=$((wait_seconds * attempt))s" >&2
  sleep "$((wait_seconds * attempt))"
  attempt=$((attempt + 1))
done
