#!/bin/bash
set -uo pipefail
umask 077
if [[ "$#" -ne 1 ]]; then
  echo "usage: bash $0 <frozen operation packet directory>" >&2
  exit 64
fi
packet="$(cd "$1" && pwd)"
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$packet/run-logs"
log="$packet/run-logs/deploy-$(date -u +%Y%m%dT%H%M%SZ).log"
exec > >(tee -a "$log") 2>&1

cleanup() {
  echo "DEPLOY_CLEANUP_START $1 $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  /usr/bin/python3 -I "$here/release-cleanup.py" "$packet" apply "$2"
  code=$?
  if [[ "$code" -eq 3 && "$1" == before ]]; then
    echo "DEPLOY_CLEANUP_TARGET_PATHS_LEFT: paths this release needs are held by the serving release, a running process or the database (see CLEANUP_TARGET_PATH_LEFT above); the running release was not changed" >&2
    result target-paths-left PREFLIGHT 4
  fi
  if [[ "$code" -eq 3 ]]; then
    echo "DEPLOY_CLEANUP_PATHS_KEPT $1: the paths listed as CLEANUP_TARGET_PATH_LEFT above are kept because the serving release, a running process or the database holds them"
  elif [[ "$code" -ne 0 ]]; then
    echo "DEPLOY_CLEANUP_FAILED $1: the deployment result is unchanged; run python3 $here/release-cleanup.py $packet plan to see what is left" >&2
  fi
}

result() {
  if [[ "$1" == passed || "$1" == recovered || "$1" == stopped-before-service-stop ]]; then
    if [[ "$1" == passed ]]; then cleanup after 0; else cleanup after 1; fi
  elif [[ "$1" == recovery-failed ]]; then
    echo "DEPLOY_CLEANUP_SKIPPED: production may be down, every copy on the server is kept for diagnosis" >&2
  elif [[ "$1" == failed-kept ]]; then
    echo "DEPLOY_CLEANUP_SKIPPED: the failed release is kept as it stopped, every copy on the server is kept for diagnosis" >&2
  fi
  echo "DEPLOY_RESULT {\"result\":\"$1\",\"stoppedAt\":\"$2\",\"exit\":$3,\"log\":\"$log\"}"
  exit "$3"
}

lock="$(dirname "$packet")/.$(basename "$packet").deploy.lock"
acquire_lock() {
  if mkdir "$lock" 2>/dev/null; then return 0; fi
  holder="$(cat "$lock/pid" 2>/dev/null || true)"
  if [[ "$holder" =~ ^[0-9]+$ ]] && ! kill -0 "$holder" 2>/dev/null; then
    echo "DEPLOY_LOCK_STALE: the process $holder that held $lock is gone; taking the lock over"
    rm -rf "$lock"
    mkdir "$lock" 2>/dev/null && return 0
    holder="$(cat "$lock/pid" 2>/dev/null || true)"
  fi
  echo "DEPLOY_ALREADY_RUNNING pid=${holder:-unknown} started=$(cat "$lock/started" 2>/dev/null || echo unknown) lock=$lock: another deploy of this packet holds the lock; wait for it to finish, or if that process is really gone remove $lock and run again" >&2
  return 1
}
if ! acquire_lock; then
  result already-running LOCK 8
fi
echo "$$" > "$lock/pid"
date -u +%Y-%m-%dT%H:%M:%SZ > "$lock/started"
trap 'rm -rf "$lock"' EXIT

on_failure_source=HIMAWARI_DEPLOY_ON_FAILURE
on_failure="${HIMAWARI_DEPLOY_ON_FAILURE:-}"
if [[ -z "$on_failure" ]]; then
  on_failure_source=packet-parameters.json
  on_failure="$(/usr/bin/python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("ON_DEPLOY_FAILURE", "rollback"))' "$packet/packet-parameters.json" 2>/dev/null || echo rollback)"
fi
if [[ "$on_failure" != rollback && "$on_failure" != keep ]]; then
  echo "DEPLOY_ON_FAILURE_INVALID $on_failure from $on_failure_source: use keep or rollback" >&2
  result invalid-on-failure OPTION 9
fi
echo "DEPLOY_ON_FAILURE $on_failure from $on_failure_source"

if [[ -f "$packet/inputs/check-packet-consistency.py" ]] && ! /usr/bin/python3 -I "$packet/inputs/check-packet-consistency.py" "$packet" > /dev/null; then
  echo "DEPLOY_PACKET_INCONSISTENT: /usr/bin/python3 -I $packet/inputs/check-packet-consistency.py $packet" >&2
  result inconsistent PACKET 3
fi

if ! /usr/bin/python3 -I "$here/generated-packet-gate.py" "$packet"; then
  echo "DEPLOY_PACKET_NOT_GENERATED: build the packet with python3 $here/make-packet.py prepare; do not copy or hand-edit an older packet" >&2
  result not-generated PACKET 6
fi

if ! /usr/bin/python3 -I "$here/script-checkout-gate.py" "$packet"; then
  echo "DEPLOY_SCRIPTS_OLDER_THAN_PACKET: these deploy scripts come from a checkout that does not contain the packet's commit; run deploy.sh from a checkout of that commit (for example a temporary checkout of origin/main)" >&2
  result old-scripts SCRIPTS 7
fi

from_step="${HIMAWARI_DEPLOY_FROM_STEP:-}"
acceptance_after_stop="${HIMAWARI_DEPLOY_ACCEPTANCE_AFTER_STOP:-0}"
if [[ -n "$from_step" && "$from_step" != S2_STOP ]]; then
  echo "DEPLOY_FROM_STEP_INVALID $from_step: only S2_STOP can be resumed from, after the steps before it passed on this host" >&2
  result invalid-from-step OPTION 9
fi
if [[ "$acceptance_after_stop" == 1 && -n "$from_step" ]]; then
  echo "DEPLOY_OPTIONS_CONFLICT: a deploy resumed from S2_STOP already ran S6_COMPUTER_CHECK before the stop" >&2
  result options-conflict OPTION 9
fi

if [[ -z "$from_step" ]]; then
  cleanup before 1
  echo "DEPLOY_PREFLIGHT_START $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if ! /usr/bin/python3 -I "$here/deploy-preflight.py" "$packet"; then
    echo "DEPLOY_PREFLIGHT_FAILED: the running release was not changed" >&2
    result preflight-failed PREFLIGHT 4
  fi
  echo "DEPLOY_PREFLIGHT_PASSED"
fi

stopped=0
legacy=(S2_STOP S3_COPY51 S7_CONFIG_APPLY S7_SWITCH_START)
actions=(S1_TRANSPORT S1_INSTALL S6_COMPUTER_CHECK S1_COPY_CHECK S7_HANDOVER)
if [[ "$acceptance_after_stop" == 1 ]]; then
  actions=(S1_TRANSPORT S1_INSTALL S1_COPY_CHECK S2_STOP S3_COPY51 S6_COMPUTER_CHECK S7_CONFIG_APPLY S7_SWITCH_START)
fi
if [[ -n "$from_step" ]]; then
  echo "DEPLOY_FROM_STEP $from_step"
  actions=(S2_STOP S3_COPY51 S7_CONFIG_APPLY S7_SWITCH_START)
fi
index=0
while [[ "$index" -lt "${#actions[@]}" ]]; do
  action="${actions[$index]}"
  index=$((index + 1))
  [[ "$action" == S2_STOP ]] && stopped=1
  echo "DEPLOY_STEP_START $action $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  /bin/bash "$packet/steps/run-user-step.sh" "$action"
  code=$?
  if [[ "$action" == S7_HANDOVER && "$code" -eq 10 ]]; then
    echo "DEPLOY_HANDOVER_NOT_ELIGIBLE: the running release cannot hand over, or cannot say whether it keeps working on the new database schema; stopping the old release for this deploy"
    actions=("${actions[@]}" "${legacy[@]}")
    continue
  fi
  if [[ "$action" == S7_HANDOVER && "$code" -eq 12 ]]; then
    echo "DEPLOY_STOPPED_AT $action exit=$code" >&2
    echo "DEPLOY_HANDED_BACK: the new release was not healthy while the old one stood by warm; the old release took over again with its own configuration" >&2
    result recovered "$action" "$code"
  fi
  if [[ "$action" == S7_HANDOVER && "$code" -ne 0 && "$code" -ne 11 ]]; then
    stopped=1
  fi
  if [[ "$code" -ne 0 ]]; then
    echo "DEPLOY_STOPPED_AT $action exit=$code" >&2
    if [[ "$stopped" -eq 0 ]]; then
      echo "DEPLOY_SERVICE_UNTOUCHED: the old release is still running" >&2
      result stopped-before-service-stop "$action" "$code"
    fi
    if [[ "$on_failure" == keep ]]; then
      echo "DEPLOY_ROLLBACK_SKIPPED owner-choice: the failed release is kept as it stopped at $action and the old release was not restored; to restore it run bash $here/rollback.sh $packet" >&2
      result failed-kept "$action" "$code"
    fi
    echo "DEPLOY_AUTO_RECOVERY_START bash $here/rollback.sh $packet"
    if bash "$here/rollback.sh" "$packet"; then
      echo "DEPLOY_AUTO_RECOVERY_PASSED: the old release is running again"
      result recovered "$action" "$code"
    fi
    echo "DEPLOY_AUTO_RECOVERY_FAILED: the rollback did not finish; see the ROLLBACK_FALLBACK_ lines for whether the old release is running" >&2
    result recovery-failed "$action" "$code"
  fi
  echo "DEPLOY_STEP_PASSED $action"
done
echo "DEPLOY_PASSED"
if [[ "$(basename "$(dirname "$packet")")" == production ]]; then
  /usr/bin/python3 -I "$here/../disk-hygiene/prune-rebuildable.py" --apply --keep "$packet" "$(dirname "$(dirname "$packet")")" || echo "DEPLOY_PRUNE_FAILED: the deployment result is unchanged" >&2
fi
result passed "" 0
