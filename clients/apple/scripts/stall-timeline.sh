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
  render="render_cpu=$(ps -A -o time=,comm= 2>/dev/null | awk '
    function seconds(t,  parts, n, days) {
      days = 0
      if (index(t, "-") > 0) { split(t, d, "-"); days = d[1]; t = d[2] }
      n = split(t, parts, ":")
      return days * 86400 + (n == 3 ? parts[1] * 3600 + parts[2] * 60 + parts[3] : parts[1] * 60 + parts[2])
    }
    {
      name = $2; sub(/.*\//, "", name)
      if (name == "SimMetalHost" || name == "SimRenderServer") total[name] += seconds($1)
    }
    END { printf "SimMetalHost:%.2f,SimRenderServer:%.2f", total["SimMetalHost"], total["SimRenderServer"] }')"
  memory=""
  if [ $((tick % 6)) -eq 0 ]; then
    memory=" mem_top=$("$(dirname "$0")/memory-by-process.sh" 5 | awk '{printf "%s%s:%dM/%dM", (NR > 1 ? "," : ""), $4, $2, $3}')"
  fi
  tick=$((tick + 1))
  echo "at=$(date -u '+%Y-%m-%dT%H:%M:%SZ') load=$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | xargs | tr ' ' ',') mem_free_percent=$(sysctl -n kern.memorystatus_level 2>/dev/null || echo unknown) pageins=$(vm_stat 2>/dev/null | sed -n 's/^Pageins: *\([0-9]*\)\./\1/p') $app $render$memory" >>"$out"
  sleep 5
done
