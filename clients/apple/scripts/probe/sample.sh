#!/usr/bin/env bash
out="$1"; stop="$2"; phase="$3"
start=$(date +%s)
: >"$out"
while [ ! -e "$stop" ]; do
  now=$(date +%s)
  running=$(ps -A -o stat= | grep -c '^R')
  total=$(ps -A -o stat= | wc -l | tr -d ' ')
  canary=$(/tmp/canary)
  {
    echo "SAMPLE t=+$((now-start))s phase=$(cat "$phase" 2>/dev/null) running=$running procs=$total $canary"
    vm_stat | awk '/Pages free|occupied by compressor|Pageins|Swapouts/{printf "  %s %s\n",$0,""}' | tr -s ' '
    top -l 2 -s 3 -n 8 -o cpu -stats pid,ppid,command,cpu,mem 2>/dev/null | awk '/^Processes:/{n++} n==2' | grep -v '^$'
  } >>"$out"
  sleep 4
done
