#!/bin/bash
set -uo pipefail
umask 077

usage() {
  echo "usage: browser-walk-beside.sh before|now --release <folder of the release> [--earlier-image]" >&2
  exit 64
}
refuse() {
  echo "OPS_REFUSED $1: $2" >&2
  exit 70
}

[[ "$#" -ge 3 && "$1" =~ ^(before|now)$ && "$2" == --release ]] || usage
whose="$1" release="$3"
shift 3
earlier_image=0
while [[ "$#" -gt 0 ]]; do
  [[ "$1" == --earlier-image ]] || usage
  earlier_image=1
  shift
done

here="$(cd "$(dirname "$0")" && pwd)"
settings="$here/computers/settings.json"
setting() { /usr/bin/python3 -I -c 'import json,sys
value=json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."): value=value[key]
print(value)' "$settings" "$1"; }
live_config="${HIMAWARI_COMPUTERS_CONFIG:-$(setting paths.config)}"
docker_bin="${HIMAWARI_COMPUTERS_DOCKER:-$(setting paths.docker)}"
node_bin="${HIMAWARI_COMPUTERS_NODE:-$(setting paths.node)}"
systemctl_bin="${HIMAWARI_OPS_SYSTEMCTL:-systemctl}"
systemd_run_bin="${HIMAWARI_OPS_SYSTEMD_RUN:-/usr/bin/systemd-run}"
walk="${HIMAWARI_OPS_BROWSER_WALK:-$here/browser-walk.sh}"
state="${HIMAWARI_COMPUTERS_BESIDE_STATE:-$(setting paths.stateDirectory)-beside}"
room="${HIMAWARI_COMPUTERS_BESIDE_ROOM:-/run/himawari-computers-beside}"
unit=himawari-computers-beside.service
socket="$room/computers.sock"
work="$(mktemp -d)"

clear_away() {
  local folder key
  "$systemctl_bin" stop "$unit" 2> /dev/null
  "$systemctl_bin" reset-failed "$unit" 2> /dev/null
  for folder in "$state"/computers/*/; do
    [[ -d "$folder" ]] || continue
    key="$(basename "$folder")"
    "$docker_bin" container rm --force "himawari-computer-$key" > /dev/null 2>&1
    "$docker_bin" network rm "himawari-computer-net-$key" > /dev/null 2>&1
  done
  rm -rf "$state" "$room"
}
trap 'clear_away; rm -rf "$work"' EXIT
trap 'exit 143' TERM HUP INT

[[ -s "$live_config" ]] || refuse BROWSER_BESIDE_CONFIG_MISSING "$live_config"
running_image() { /usr/bin/python3 -I -c 'import json,sys
config=json.load(open(sys.argv[1]))
print((config["projects"] if sys.argv[2] == "project" else config)["image"]["digest"])' "$live_config" "$1"; }
image="$(running_image browser)" || refuse BROWSER_BESIDE_CONFIG_INVALID "$live_config"
project_image="$(running_image project)" || refuse BROWSER_BESIDE_CONFIG_INVALID "$live_config"
if [[ "$earlier_image" == 1 ]]; then
  image="$(cat "$live_config.previous-image" 2> /dev/null)" || refuse BROWSER_BESIDE_IMAGE_UNKNOWN "no browser image ran before this one"
fi
"$docker_bin" image inspect "$image" > /dev/null 2>&1 || refuse BROWSER_BESIDE_IMAGE_GONE "$image"
group_id="$(/usr/bin/python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["socket"]["groupId"])' "$live_config")"
host_main="$(/usr/bin/python3 -I "$here/computers/render.py" "$settings" "$release" "$image" "$project_image" "$group_id" "$work/rendered.json" "$work/unit")" \
  || refuse BROWSER_BESIDE_CONFIG_INVALID "$release"
[[ -f "$host_main" ]] || refuse BROWSER_BESIDE_RELEASE_MISSING "$host_main"
/usr/bin/python3 -I "$here/computers/beside-config.py" "$work/rendered.json" "$work/config.json" "$state" "$socket" \
  || refuse BROWSER_BESIDE_CONFIG_INVALID "$work/rendered.json"

clear_away
mkdir -p "$state" "$room"
"$systemd_run_bin" --quiet --collect --unit "$unit" -p Type=exec -p RuntimeMaxSec=900 -p TimeoutStopSec=30 \
  -E "PATH=$(dirname "$node_bin"):/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" -E LANG=C.UTF-8 \
  -- "$node_bin" --no-global-search-paths "$host_main" --config "$work/config.json" \
  || refuse BROWSER_BESIDE_NOT_STARTED "$release"
for _ in $(seq 1 30); do
  [[ -S "$socket" ]] && break
  "$systemctl_bin" is-active --quiet "$unit" || break
  sleep 1
done
[[ -S "$socket" ]] || refuse BROWSER_BESIDE_NOT_STARTED "the computer service of $release did not open $socket; see journalctl -u $unit"
echo "OPS_BROWSER_BESIDE $whose release=$release image=$image"
"$walk" "--beside=$socket" "--$whose"
