#!/bin/bash
set -euo pipefail
[[ "$#" == 5 ]] || { echo "usage: sudo bash start-eval-computers.sh <node> <image digest> <project image digest> <socket group id> <work directory>" >&2; exit 64; }
[[ "$(id -u)" == 0 ]] || { echo "EVAL_COMPUTERS_NEEDS_ROOT" >&2; exit 77; }
node_bin="$1"
digest="$2"
project_digest="$3"
group_id="$4"
work="$5"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
settings="$repo/scripts/operations/computers/settings.json"
for image in "$digest" "$project_digest"; do
  [[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo "EVAL_COMPUTERS_IMAGE_DIGEST_INVALID $image" >&2; exit 2; }
done
mkdir -p "$work/state" "$work/socket" "$work/models"
chmod 0700 "$work/state"
chown "${SUDO_UID:-0}:$group_id" "$work/models"
chmod 0750 "$work/models"
config="$work/config.json"
socket="$work/socket/computers.sock"
/usr/bin/python3 -I - "$settings" "$digest" "$project_digest" "$group_id" "$work/state" "$socket" "$work/models/project-models.sock" "$config" <<'PY'
import json
import sys

settings_path, digest, project_digest, group_id, state, socket, relay, out = sys.argv[1:9]
computer = json.load(open(settings_path))["computer"]
config = {
    "schemaVersion": "user-computers.v1",
    "docker": {"executable": "/usr/bin/docker", "host": None},
    "runtime": computer["runtime"],
    "image": {"reference": None, "digest": digest},
    "stateDirectory": state,
    "socket": {"path": socket, "groupId": int(group_id)},
    "disk": computer["disk"],
    "resources": computer["resources"],
    "admission": computer["admission"],
    "idle": {**computer["idle"], "stopAfterMs": 60000, "checkIntervalMs": 10000},
    "commandTimeoutMs": computer["commandTimeoutMs"],
    "stopGraceSeconds": computer["stopGraceSeconds"],
    "beforeStop": computer["beforeStop"],
    "hostPaths": {"runtimeRoots": ["/tmp"], "seedRoots": ["/tmp"]},
    "projects": {
        "image": {"reference": None, "digest": project_digest},
        "relaySocket": relay,
        **computer["projects"],
    },
}
with open(out, "w") as handle:
    json.dump(config, handle, indent=2)
PY
chmod 0600 "$config"
through_machine="$here/hosted-machine-egress"
wall=()
if [[ -n "${EVAL_PAST_EXAMS_FILE:-}" ]]; then
  export EVAL_PAST_EXAMS_FILE
  "$node_bin" "$through_machine.ts" || { echo "EVAL_COMPUTERS_CANNOT_REACH_GITHUB" >&2; exit 5; }
  wall=(--import "$here/past-exams-wall.mjs")
fi
nohup "$node_bin" --import "$through_machine.mjs" ${wall[@]+"${wall[@]}"} "$repo/packages/runtime-sandbox/src/user-computer/host-main.ts" --config "$config" >"$work/host.log" 2>&1 &
echo "$!" >"$work/host.pid"
for _ in $(seq 1 60); do
  if [[ -S "$socket" ]] && grep -q USER_COMPUTER_HOST_READY "$work/host.log"; then
    if ! grep -qx EXAM_THROUGH_THIS_MACHINE "$work/host.log"; then
      echo "EVAL_COMPUTERS_NOT_THROUGH_THIS_MACHINE" >&2
      exit 4
    fi
    if [[ "${#wall[@]}" -gt 0 ]] && ! grep -qx EXAM_WALL_UP "$work/host.log"; then
      echo "EVAL_COMPUTERS_WITHOUT_EXAM_WALL" >&2
      exit 4
    fi
    echo "EVAL_COMPUTERS_READY $socket"
    exit 0
  fi
  kill -0 "$(cat "$work/host.pid")" 2>/dev/null || break
  sleep 1
done
cat "$work/host.log" >&2
echo "EVAL_COMPUTERS_NOT_READY $socket" >&2
exit 3
