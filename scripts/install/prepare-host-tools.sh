#!/bin/bash
set -euo pipefail
umask 022

usage() {
  echo "usage: prepare-host-tools.sh <git revision>" >&2
  echo "  Run as root on the target host after first-install.sh. Installs the build account's materials." >&2
  exit 64
}
[[ $# -eq 1 ]] || usage
revision=$1
[[ $(id -u) -eq 0 ]] || { echo "PREPARE_HOST_NEEDS_ROOT" >&2; exit 1; }

build_user=himawari-build
build_home=/home/$build_user
source_dir=$build_home/src

machine=$(uname -m)
case "$machine" in
  aarch64 | arm64) platform=linux-arm64 ;;
  x86_64 | amd64) platform=linux-x64 ;;
  *) echo "PREPARE_HOST_ARCH_UNSUPPORTED $machine" >&2; exit 1 ;;
esac
echo "PREPARE_HOST_TARGET host=$(hostname) arch=$machine platform=$platform"

step() { echo "PREPARE_HOST_STEP $1"; }

step packages
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends curl ca-certificates >/dev/null

step source
id "$build_user" >/dev/null 2>&1 || { echo "PREPARE_HOST_BUILD_ACCOUNT_MISSING run first-install.sh first" >&2; exit 1; }
[[ -d "$source_dir/.git" ]] || { echo "PREPARE_HOST_SOURCE_MISSING $source_dir run first-install.sh first" >&2; exit 1; }
runuser -u "$build_user" -- git -C "$source_dir" fetch -q origin "$revision" || runuser -u "$build_user" -- git -C "$source_dir" fetch -q origin
runuser -u "$build_user" -- git -C "$source_dir" checkout -q --force --detach "$revision"
lock=$source_dir/ci/toolchain-lock.json

step builder-layout
builder_root=$build_home/packet-builder
install -d -m 0755 -o "$build_user" -g "$build_user" "$builder_root"
for directory in work scripts source evidence tools browsers materials; do
  install -d -m 0755 -o "$build_user" -g "$build_user" "$builder_root/$directory"
done
if [[ ! -d "$builder_root/source/.git" ]]; then
  origin_url="$(runuser -u "$build_user" -- git -C "$source_dir" remote get-url origin)"
  runuser -u "$build_user" -- git clone -q "$origin_url" "$builder_root/source"
fi
runuser -u "$build_user" -- git -C "$builder_root/source" fetch -q origin
runuser -u "$build_user" -- git -C "$builder_root/source" checkout -q --force --detach "$revision"

step builder-python
read -r python_url python_sha python_version < <(python3 -I - "$lock" "$platform" <<'PYTHON'
import json, sys
lock = json.load(open(sys.argv[1]))['python']
artifact = lock['artifacts'][sys.argv[2]]
print(artifact['url'], artifact['sha256'], lock['version'])
PYTHON
)
python_material=$builder_root/materials/python-$python_version.tar.gz
if [[ ! -f "$python_material" || "$(sha256sum "$python_material" | cut -d ' ' -f 1)" != "$python_sha" ]]; then
  curl -fsSL "$python_url" -o "$python_material.part"
  [[ "$(sha256sum "$python_material.part" | cut -d ' ' -f 1)" == "$python_sha" ]] || { rm -f "$python_material.part"; echo "PREPARE_HOST_PYTHON_DIGEST_MISMATCH" >&2; exit 1; }
  mv "$python_material.part" "$python_material"
  chown "$build_user:$build_user" "$python_material"
fi
echo "PREPARE_HOST_PYTHON sha256=$python_sha"

step builder-tools
tools_dir=$builder_root/tools
if [[ ! -x "$tools_dir/bin/node" ]]; then
  read -r node_url node_sha node_version < <(python3 -I - "$lock" "$platform" <<'PYTHON'
import json, sys
node = json.load(open(sys.argv[1]))['node']
version = node['baseline']
artifact = node['releases'][version]['artifacts'][sys.argv[2]]
print(artifact['url'], artifact['sha256'], version)
PYTHON
)
  bootstrap=$(mktemp -d)
  curl -fsSL "$node_url" -o "$bootstrap/node.tar.gz"
  [[ "$(sha256sum "$bootstrap/node.tar.gz" | cut -d ' ' -f 1)" == "$node_sha" ]] || { rm -rf "$bootstrap"; echo "PREPARE_HOST_NODE_DIGEST_MISMATCH" >&2; exit 1; }
  tar -xzf "$bootstrap/node.tar.gz" -C "$bootstrap" --no-same-owner
  chmod -R a+rX "$bootstrap"
  bootstrap_node=$(echo "$bootstrap"/node-v*/bin/node)
  rm -rf "$tools_dir"
  runuser -u "$build_user" -- env -i HOME="$build_home" PATH=/usr/bin:/bin bash -c 'cd "$1" && "$2" scripts/ci/install-tools.mjs --directory "$3"' _ "$source_dir" "$bootstrap_node" "$tools_dir" >/dev/null
  rm -rf "$bootstrap"
fi
tools_node_version=$("$tools_dir/bin/node" --version)
echo "PREPARE_HOST_TOOLS node=$tools_node_version"

step builder-browsers
runuser -u "$build_user" -- env -i HOME="$build_home" PATH="$tools_dir/bin:/usr/bin:/bin" bash -c 'cd "$1" && bash scripts/delivery-mode/hermes/install-dependencies-if-changed.sh "$1" "$2" "$3/prepare-dependencies-$4"' _ "$source_dir" "$tools_dir" "$builder_root/evidence" "$(date +%s)"
"$tools_dir/bin/node" "$source_dir/node_modules/playwright/cli.js" install-deps chromium >/dev/null
runuser -u "$build_user" -- env -i HOME="$build_home" PATH="$tools_dir/bin:/usr/bin:/bin" PLAYWRIGHT_BROWSERS_PATH="$builder_root/browsers" "$tools_dir/bin/node" "$source_dir/node_modules/playwright/cli.js" install chromium >/dev/null
echo "PREPARE_HOST_BROWSERS chromium=$(ls "$builder_root/browsers" | grep -c '^chromium')"

echo "PREPARE_HOST_OK platform=$platform"
