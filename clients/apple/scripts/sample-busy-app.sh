#!/usr/bin/env bash
set -u
out="${1:?output directory}"
mkdir -p "$out"
busy=0
last=0
while true; do
  sleep 5
  pid=$(pgrep -f 'Himawari.app/Himawari' | head -1 || true)
  if [ -z "$pid" ]; then busy=0; continue; fi
  cpu=$(ps -o %cpu= -p "$pid" 2>/dev/null | awk '{print int($1)}')
  if [ "${cpu:-0}" -ge 80 ]; then busy=$((busy + 1)); else busy=0; fi
  now=$(date +%s)
  if [ "$busy" -ge 3 ] && [ $((now - last)) -ge 60 ]; then
    last=$now
    /usr/bin/sample "$pid" 3 -file "$out/busy-$(date -u +%H%M%S)-$pid.txt" >/dev/null 2>&1 || true
  fi
done
