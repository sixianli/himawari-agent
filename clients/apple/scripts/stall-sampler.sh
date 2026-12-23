#!/usr/bin/env bash
set -u

here="$(cd "$(dirname "$0")" && pwd)"
work="${1:?work directory}"
cap="${STALL_SAMPLE_CAP_SECONDS:-30}"
gap="${STALL_SNAPSHOT_GAP_SECONDS:-5}"
limit=5
taken=0
sampling=""

sample_with_cap() {
  local pid="$1" taken="$2" load="$3" started="$4"
  local stopped="$work/stall-$pid-$taken.stopped"
  sample "$pid" 5 -mayDie -file "$work/stall-$pid-$taken.log" >/dev/null 2>&1 &
  local job=$!
  (sleep "$cap" && : >"$stopped" && kill "$job" 2>/dev/null) >/dev/null 2>&1 &
  local guard=$!
  "$here/stall-snapshot.sh" "$pid" during >"$load" 2>&1
  wait "$job"
  local status=$?
  kill "$guard" 2>/dev/null
  local outcome="finished exit=$status"
  if [ -e "$stopped" ] && [ "$status" -ne 0 ]; then
    outcome="stopped_at_cap cap_seconds=$cap"
  fi
  rm -f "$stopped"
  echo "SAMPLE seconds=5 started=$started ended=$(date -u '+%Y-%m-%dT%H:%M:%SZ') outcome=$outcome" >>"$load"
  "$here/stall-snapshot.sh" "$pid" after >>"$load" 2>&1
}

snapshots_only() {
  local pid="$1" load="$2" started="$3"
  "$here/stall-snapshot.sh" "$pid" during >"$load" 2>&1
  sleep "$gap"
  echo "SAMPLE skipped reason=previous_sample_still_running started=$started" >>"$load"
  "$here/stall-snapshot.sh" "$pid" after >>"$load" 2>&1
}

while IFS= read -r line; do
  pid="$(sed -n 's/.*Himawari\[\([0-9]*\):.*/\1/p' <<<"$line")"
  [ -n "$pid" ] && [ "$taken" -lt "$limit" ] || continue
  taken=$((taken + 1))
  echo "$line" >>"$work/stall-samples.log"
  load="$work/stall-$pid-$taken-load.log"
  started="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  if [ -n "$sampling" ] && kill -0 "$sampling" 2>/dev/null; then
    echo "IOS_E2E_STALL_SAMPLE_SKIPPED pid=$pid reason=previous_sample_still_running" >>"$work/stall-samples.log"
    snapshots_only "$pid" "$load" "$started" &
    continue
  fi
  sample_with_cap "$pid" "$taken" "$load" "$started" &
  sampling=$!
done
wait
