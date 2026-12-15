#!/usr/bin/env bash
set -u
out="${1:?output file}"
stop="${2:?stop file}"
: >"$out"
while [ ! -e "$stop" ]; do
  date '+%Y-%m-%d %H:%M:%S' >>"$out"
  sleep 1
done
