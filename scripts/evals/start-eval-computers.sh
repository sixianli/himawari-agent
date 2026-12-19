#!/bin/bash
set -euo pipefail
[[ "$#" == 4 ]] || { echo "usage: sudo bash start-eval-computers.sh <node> <image digest> <socket group id> <work directory>" >&2; exit 64; }
[[ "$(id -u)" == 0 ]] || { echo "EVAL_COMPUTERS_NEEDS_ROOT" >&2; exit 77; }
node_bin="$1"
digest="$2"
group_id="$3"
work="$4"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
settings="$repo/scripts/operations/computers/settings.json"
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo "EVAL_COMPUTERS_IMAGE_DIGEST_INVALID $digest" >&2; exit 2; }
mkdir -p "$work/state" "$work/socket"
chmod 0700 "$work/state"
config="$work/config.json"
socket="$work/socket/computers.sock"
/usr/bin/python3 -I - "$settings" "$digest" "$group_id" "$work/state" "$socket" "$config" <<'PY'
import json
import sys

settings_path, digest, group_id, state, socket, out = sys.argv[1:7]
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
}
with open(out, "w") as handle:
    json.dump(config, handle, indent=2)
PY
chmod 0600 "$config"
nohup "$node_bin" "$repo/packages/runtime-sandbox/src/user-computer/host-main.ts" --config "$config" >"$work/host.log" 2>&1 &
echo "$!" >"$work/host.pid"
for _ in $(seq 1 60); do
  if [[ -S "$socket" ]] && grep -q USER_COMPUTER_HOST_READY "$work/host.log"; then
    echo "EVAL_COMPUTERS_READY $socket"
    exit 0
  fi
  kill -0 "$(cat "$work/host.pid")" 2>/dev/null || break
  sleep 1
done
cat "$work/host.log" >&2
echo "EVAL_COMPUTERS_NOT_READY $socket" >&2
exit 3
