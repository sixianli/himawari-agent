#!/bin/bash
set -euo pipefail
usage() {
  cat >&2 <<'TEXT'
usage: bash install-computers.sh ensure --release <release prefix> --images <computer-images.json>
       bash install-computers.sh go-back --release <release prefix>
       bash install-computers.sh prepare [--images <computer-images.json>]
       bash install-computers.sh render --release <release prefix> --image-digest <sha256:...> --project-image-digest <sha256:...> --group-id <gid> --config <file> --unit <file>
       bash install-computers.sh status
TEXT
  exit 64
}
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
settings="$here/settings.json"
release=""
digest=""
project_digest=""
group_id=""
config_out=""
unit_out=""
images=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --images) images="${2:-}"; shift 2 ;;
    --release) release="${2:-}"; shift 2 ;;
    --image-digest) digest="${2:-}"; shift 2 ;;
    --project-image-digest) project_digest="${2:-}"; shift 2 ;;
    --group-id) group_id="${2:-}"; shift 2 ;;
    --config) config_out="${2:-}"; shift 2 ;;
    --unit) unit_out="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done

refuse() { echo "COMPUTERS_INSTALL_REFUSED $1: ${2:-}" >&2; exit "${3:-2}"; }
setting() { /usr/bin/python3 -I -c 'import json,sys
value=json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."): value=value[key]
print(value)' "$settings" "$1"; }

render() {
  /usr/bin/python3 -I "$here/render.py" "$settings" "$release" "$digest" "$project_digest" "$group_id" "$config_out" "$unit_out"
}

if [[ "$mode" == render ]]; then
  [[ -n "$release" && -n "$digest" && -n "$project_digest" && -n "$group_id" && -n "$config_out" && -n "$unit_out" ]] || usage
  render
  exit 0
fi

config_path="$(setting paths.config)"
unit_path="$(setting paths.unit)"
socket_path="$(setting paths.socket)"
docker_bin="$(setting paths.docker)"
node_bin="$(setting paths.node)"
previous_image="$config_path.previous-image"
service_group="$(setting serviceGroup)"
repository="$(setting image.repository)"
project_repository="$(setting image.projectRepository)"
registry="$(setting image.registry)"

if [[ "$mode" == status ]]; then
  systemctl is-active himawari-computers.service || true
  [[ -S "$socket_path" ]] && echo "COMPUTERS_SOCKET_PRESENT $socket_path" || echo "COMPUTERS_SOCKET_MISSING $socket_path"
  "$docker_bin" ps --filter "label=io.himawari.computer" --format '{{.Names}} {{.Status}}' 2>/dev/null || true
  exit 0
fi

[[ "$mode" == ensure || "$mode" == go-back || "$mode" == prepare ]] || usage
[[ "$mode" != prepare || -z "$release" ]] || usage
[[ "$mode" != ensure || -n "$images" ]] || usage
[[ "$(id -u)" == 0 ]] || refuse NEEDS_ROOT "run as root" 77
if [[ "$mode" != prepare ]]; then
  [[ -n "$release" ]] || usage
  [[ -d "$release/lib/himawari-agent" ]] || refuse RELEASE_MISSING "$release/lib/himawari-agent" 3
fi
[[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin" 3
group_id="$(getent group "$service_group" | cut -d: -f3)"
[[ -n "$group_id" ]] || refuse GROUP_MISSING "$service_group" 3

step() { echo "COMPUTERS_STEP $1"; }
fetched_image() {
  local reference tries=0
  reference="$(/usr/bin/python3 -I -c 'import json, re, sys
reference = json.load(open(sys.argv[1]))[sys.argv[2]]
if not re.fullmatch(re.escape(sys.argv[3]) + "@sha256:[0-9a-f]{64}", reference):
    raise SystemExit("COMPUTERS_IMAGE_REFERENCE_INVALID " + reference)
print(reference)' "$images" "$1" "$registry/$2")" || refuse IMAGE_LIST_INVALID "$images" 3
  until "$docker_bin" image inspect "$reference" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [[ "$tries" -le 3 ]] || refuse IMAGE_NOT_FETCHED "$reference" 3
    timeout 600 "$docker_bin" pull --quiet "$reference" >/dev/null || sleep "$tries"
  done
  "$docker_bin" tag "$reference" "$registry/$2:$version"
  "$docker_bin" image inspect --format '{{.Id}}' "$reference"
}
running_image() { /usr/bin/python3 -I -c 'import json,sys
config=json.load(open(sys.argv[1]))
print((config["projects"] if sys.argv[2] == "project" else config)["image"]["digest"])' "$config_path" "$1" 2>/dev/null; }

if [[ "$mode" == go-back ]]; then
  digest="$(cat "$previous_image" 2>/dev/null || true)"
  [[ -n "$digest" && "$digest" != "$(running_image browser || true)" ]] || refuse NOTHING_TO_GO_BACK_TO "no other image ran before this one" 5
  "$docker_bin" image inspect "$digest" >/dev/null 2>&1 || refuse PREVIOUS_IMAGE_GONE "$digest" 5
  project_digest="$(running_image project)" || refuse PROJECT_IMAGE_UNKNOWN "$config_path names no project image" 5
else
  step docker
  if [[ ! -x "$docker_bin" ]]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq docker.io >/dev/null
  fi
  systemctl enable --now docker.service >/dev/null

  step gvisor
  arch="$(uname -m)"
  gvisor_release="$(setting gvisor.release)"
  gvisor_sha="$(setting "gvisor.sha512.$arch")" || refuse GVISOR_ARCH_UNSUPPORTED "$arch" 3
  installed="$(/usr/local/bin/runsc --version 2>/dev/null | sed -n 's/^runsc version release-//p' | head -1 || true)"
  if [[ "$installed" != "$gvisor_release" ]]; then
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    url="$(setting gvisor.url)"
    url="${url//\{release\}/$gvisor_release}"
    url="${url//\{arch\}/$arch}"
    curl -fsSL --retry 3 -o "$work/gvisor.tar.bz2" "$url"
    echo "$gvisor_sha  $work/gvisor.tar.bz2" | sha512sum -c - >/dev/null || refuse GVISOR_CHECKSUM "$url" 3
    mkdir -p /opt/gvisor
    tar -xjf "$work/gvisor.tar.bz2" -C /opt/gvisor
    install -m 0755 /opt/gvisor/runsc /usr/local/bin/runsc
    [[ -f /opt/gvisor/containerd-shim-runsc-v1 ]] && install -m 0755 /opt/gvisor/containerd-shim-runsc-v1 /usr/local/bin/containerd-shim-runsc-v1
  fi
  registered_runsc() { "$docker_bin" info --format '{{with index .Runtimes "runsc"}}{{.Path}}{{end}}' 2>/dev/null || true; }
  if [[ "$(registered_runsc)" != /usr/local/bin/runsc ]]; then
    /usr/local/bin/runsc install
    systemctl reload docker.service || systemctl restart docker.service
  fi
  "$docker_bin" info --format '{{json .Runtimes}}' | grep -q '"runsc"' || refuse GVISOR_NOT_REGISTERED "docker does not list runsc" 3

  step image
  version="$(git -C "$repo" rev-parse --short=12 HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"
  tag="$repository:$version"
  project_tag="$project_repository:$version"
  if [[ -n "$images" ]]; then
    digest="$(fetched_image computer "$repository")"
    project_digest="$(fetched_image project "$project_repository")"
    echo "COMPUTERS_IMAGES_FETCHED computer=$digest project=$project_digest"
  else
    "$docker_bin" build -q --target computer -t "$tag" "$repo/packages/runtime-sandbox/computer-image" >/dev/null
    digest="$("$docker_bin" image inspect --format '{{.Id}}' "$tag")"
  fi
  "$docker_bin" run --rm --runtime=runsc --network none "$digest" sh -c 'node --version && test -x /usr/local/bin/himawari-browser' >/dev/null || refuse IMAGE_CHECK_FAILED "$tag" 3
  for selftest in "$repo"/apps/agent-service/src/skills/*/selftest.sh; do
    [[ -f "$selftest" ]] || continue
    skill="$(basename "$(dirname "$selftest")")"
    "$docker_bin" run --rm --runtime=runsc --network none -v "$(dirname "$selftest"):/opt/himawari/skill:ro" "$digest" sh /opt/himawari/skill/selftest.sh >/dev/null || refuse SKILL_SELFTEST_FAILED "$skill $tag" 3
  done

  if [[ -z "$images" ]]; then
    "$docker_bin" build -q --target project -t "$project_tag" "$repo/packages/runtime-sandbox/computer-image" >/dev/null
    project_digest="$("$docker_bin" image inspect --format '{{.Id}}' "$project_tag")"
  fi
  "$docker_bin" run --rm --runtime=runsc --network none "$project_digest" sh -c 'pi --version && gh --version && git --version && make --version && test -x /usr/bin/tini' >/dev/null || refuse PROJECT_IMAGE_CHECK_FAILED "$project_tag" 3
fi

if [[ "$mode" == prepare ]]; then
  echo "COMPUTERS_PREPARED image=$digest"
  echo "COMPUTERS_PREPARED_PROJECT image=$project_digest"
  exit 0
fi

was="$(running_image browser || true)"
[[ "$was" != "$digest" ]] || echo "COMPUTERS_BROWSER_UNCHANGED image=$digest"
if [[ "$mode" == ensure && -n "$was" && "$was" != "$digest" ]]; then
  printf '%s\n' "$was" > "$previous_image"
  chmod 0600 "$previous_image"
fi

step config
staging="$(mktemp -d)"
config_out="$staging/config.json"
unit_out="$staging/himawari-computers.service"
host_main="$(render)"
[[ -f "$host_main" ]] || refuse HOST_MAIN_MISSING "$host_main" 3
mkdir -p "$(dirname "$config_path")" "$(setting paths.stateDirectory)"
chmod 0700 "$(setting paths.stateDirectory)"
changed=0
if ! cmp -s "$config_out" "$config_path"; then
  [[ -f "$config_path" ]] && cp -p "$config_path" "$config_path.previous"
  install -m 0600 -o root -g root "$config_out" "$config_path"
  changed=1
fi
if ! cmp -s "$unit_out" "$unit_path"; then
  install -m 0644 -o root -g root "$unit_out" "$unit_path"
  systemctl daemon-reload
  changed=1
fi
rm -rf "$staging"

step service
systemctl enable himawari-computers.service >/dev/null 2>&1
if [[ "$changed" == 1 ]] || ! systemctl is-active --quiet himawari-computers.service; then
  systemctl restart himawari-computers.service
fi
for _ in $(seq 1 30); do
  [[ -S "$socket_path" ]] && systemctl is-active --quiet himawari-computers.service && break
  sleep 1
done
systemctl is-active --quiet himawari-computers.service || { journalctl -u himawari-computers.service --no-pager -n 30 >&2 || true; refuse SERVICE_NOT_ACTIVE "himawari-computers.service" 4; }
[[ -S "$socket_path" ]] || refuse SOCKET_MISSING "$socket_path" 4
[[ "$(stat -c %g "$socket_path")" == "$group_id" ]] || refuse SOCKET_GROUP "$socket_path" 4

if [[ "$mode" == ensure ]]; then
  step prune
  /usr/bin/python3 -I "$here/prune-images.py" "$docker_bin" "$repository,$project_repository,$registry/$repository,$registry/$project_repository" "$digest" "$project_digest" "$(cat "$previous_image" 2>/dev/null || true)" || echo "COMPUTERS_IMAGES_NOT_PRUNED: images of earlier releases may still take room" >&2
fi

echo "COMPUTERS_READY image=$digest project_image=$project_digest release=$release"
