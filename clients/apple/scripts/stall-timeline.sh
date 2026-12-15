#!/usr/bin/env bash
set -u
out="${1:?output file}"
stop="${2:?stop file}"
: >"$out"
tick=0
while [ ! -e "$stop" ]; do
  pid="$(pgrep -f 'Himawari.app/Himawari' | head -1 || true)"
  app="app_pid=none"
  if [ -n "$pid" ]; then
    app="app_pid=$pid app=$(ps -o state=,time=,rss= -p "$pid" 2>/dev/null | xargs | tr ' ' ',')"
  fi
  memory=""
  if [ $((tick % 6)) -eq 0 ]; then
    memory=" mem_top=$(ps -Ao rss=,comm= -m 2>/dev/null | head -5 | sed -e 's/^ *\([0-9]*\) .*\/\([^/]*\)$/\2:\1K/;t' -e 's/^ *\([0-9]*\) \(.*\)$/\2:\1K/' | tr '\n' ',' | tr ' ' '_')"
  fi
  tick=$((tick + 1))
  echo "at=$(date -u '+%Y-%m-%dT%H:%M:%SZ') load=$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | xargs | tr ' ' ',') mem_free_percent=$(sysctl -n kern.memorystatus_level 2>/dev/null || echo unknown) pageins=$(vm_stat 2>/dev/null | sed -n 's/^Pageins: *\([0-9]*\)\./\1/p') $app$memory" >>"$out"
  sleep 5
done
