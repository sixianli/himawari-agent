#!/bin/bash
set -euo pipefail
umask 022

usage() {
  echo "usage: first-install.sh --package <release-package.tar> <seed directory> [--public-origin <url>]" >&2
  echo "  release-package.tar: what the Release package workflow made for the commit this script is checked out at" >&2
  echo "  seed directory: a tree holding etc/himawari/config.json and var/lib/himawari/state/secrets from the previous host" >&2
  exit 64
}
package_tar=""
seed=""
public_origin=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --package) package_tar=${2:?}; shift 2 ;;
    --public-origin) public_origin=${2:?}; shift 2 ;;
    -*) usage ;;
    *) [[ -z "$seed" ]] || usage; seed=$1; shift ;;
  esac
done
[[ -n "$package_tar" && -n "$seed" ]] || usage
[[ $(id -u) -eq 0 ]] || { echo "FIRST_INSTALL_NEEDS_ROOT" >&2; exit 1; }
[[ -f "$seed/etc/himawari/config.json" ]] || { echo "FIRST_INSTALL_SEED_CONFIG_MISSING" >&2; exit 1; }

source_dir=$(cd "$(dirname "$0")/../.." && pwd)
service_user=himawari-prod
build_user=himawari-build
install_root=/opt/himawari
state_parent=/var/lib/himawari
config_dir=/etc/himawari
build_home=/home/$build_user

machine=$(uname -m)
case "$machine" in
  aarch64 | arm64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "FIRST_INSTALL_ARCH_UNSUPPORTED $machine" >&2; exit 1 ;;
esac
platform=linux-$arch
echo "FIRST_INSTALL_TARGET host=$(hostname) arch=$machine platform=$platform"

step() { echo "FIRST_INSTALL_STEP $1"; }

step packages
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git python3 curl ca-certificates >/dev/null

step accounts
id "$build_user" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$build_home" --shell /bin/bash "$build_user"
install -d -m 0750 -o "$build_user" -g "$build_user" "$build_home"
id "$service_user" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$state_parent/state" --shell /usr/sbin/nologin "$service_user"
service_uid=$(id -u "$service_user")
service_gid=$(id -g "$service_user")
echo "FIRST_INSTALL_ACCOUNTS service=$service_user uid=$service_uid gid=$service_gid build=$build_user"

step package
work=$(mktemp -d)
chmod 0755 "$work"
trap 'rm -rf "$work"' EXIT
package=$work/package
source_tree=$(git -C "$source_dir" rev-parse 'HEAD^{tree}') || { echo "FIRST_INSTALL_CHECKOUT_NOT_GIT $source_dir" >&2; exit 1; }
[[ -z "$(git -C "$source_dir" status --porcelain --untracked-files=all)" ]] || { echo "FIRST_INSTALL_CHECKOUT_DIRTY $source_dir" >&2; exit 1; }
python3 -I "$source_dir/scripts/delivery-mode/release-package/package.py" unpack "$package_tar" "$package" --tree "$source_tree"
package_value() { python3 -I -c 'import json,sys; value=json.load(open(sys.argv[1])); [value := value[key] for key in sys.argv[2:]]; print(value)' "$package/package.json" "$@"; }
[[ "$(package_value arch)" == "$arch" ]] || { echo "FIRST_INSTALL_PACKAGE_OTHER_MACHINE package=$(package_value arch) host=$arch" >&2; exit 1; }
full_revision=$(git -C "$source_dir" rev-parse HEAD)
short_revision=${full_revision:0:8}
echo "FIRST_INSTALL_REVISION $full_revision built=$(package_value commit)"

step node
mkdir -p "$install_root"
node_prefix=$install_root/node
lock=$source_dir/ci/toolchain-lock.json
read -r node_version node_url node_sha < <(python3 -I - "$lock" "$platform" <<'PYTHON'
import json, sys
lock = json.load(open(sys.argv[1]))
version = lock['node']['baseline']
artifact = lock['node']['releases'][version]['artifacts'][sys.argv[2]]
print(version, artifact['url'], artifact['sha256'])
PYTHON
)
if [[ ! -x "$node_prefix/bin/node" || "$("$node_prefix/bin/node" --version)" != "v$node_version" ]]; then
  tarball=$(mktemp /tmp/node-XXXXXX.tar.gz)
  curl -fsSL "$node_url" -o "$tarball"
  [[ "$(sha256sum "$tarball" | cut -d ' ' -f 1)" == "$node_sha" ]] || { echo "FIRST_INSTALL_NODE_DIGEST_MISMATCH" >&2; exit 1; }
  rm -rf "$node_prefix"
  mkdir -p "$node_prefix"
  tar -xzf "$tarball" -C "$node_prefix" --strip-components 1 --no-same-owner
  rm -f "$tarball"
fi
if [[ -n "$(find "$node_prefix" \( ! -user root -o ! -group root -o -perm /022 \) ! -type l -print -quit)" ]]; then
  echo "FIRST_INSTALL_NODE_NOT_ROOT_OWNED $node_prefix: run chown -R root:root $node_prefix and chmod -R go-w $node_prefix" >&2
  exit 1
fi
node_sha_installed=$(sha256sum "$node_prefix/bin/node" | cut -d ' ' -f 1)
echo "FIRST_INSTALL_NODE $("$node_prefix/bin/node" --version) sha256=$node_sha_installed"

step install
date_stamp=$(date -u +%Y-%m-%d)
prefix=$install_root/releases/$date_stamp-$short_revision
if [[ ! -d "$prefix/lib" ]]; then
  mkdir -p "$install_root/releases" "$work/python"
  [[ -d "$source_dir/node_modules" ]] || tar -xzf "$package/node-modules.tar.gz" -C "$source_dir" --no-same-owner
  tar -xzf "$package"/python-*.tar.gz -C "$work/python" --no-same-owner
  artifact=$(ls "$package"/linux-*.tar.gz)
  (cd "$source_dir" && env HIMAWARI_CI_PYTHON="$work/python/python/bin/python3" PATH="$node_prefix/bin:/usr/bin:/bin" node scripts/install-node-runtime.mjs --prefix "$prefix" --artifact "$artifact" --context "$package/context.json" --expected-sha256 "$(package_value files "$(basename "$artifact")" sha256)")
fi
operations=$install_root/operations/first-install
mkdir -p "$operations"
install -m 0644 "$source_dir/scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs" "$operations/pair-supervisor.mjs"

step config
mkdir -p "$state_parent"
install -d -m 0755 -o "$service_user" -g "$service_user" "$config_dir"
chown "$service_user:$service_user" "$state_parent"
chmod 0755 "$state_parent"
config=$config_dir/config.json
python3 -I - "$seed/etc/himawari/config.json" "$config" "$prefix" "$public_origin" <<'PYTHON'
import json, sys
source, target, prefix, origin = sys.argv[1:5]
config = json.load(open(source))
policy = config.get('runPolicy', {})
policy.pop('ownerProposals', None)
policy.pop('deliveryTiming', None)
if 'thinkInbox' in policy:
    inbox = policy.pop('thinkInbox')
    if isinstance(inbox, dict):
        inbox.pop('worth', None)
    policy.setdefault('inbox', inbox)
if isinstance(policy.get('inbox'), dict):
    policy['inbox'].pop('worth', None)
config['http'].pop('staticRoot', None)
if origin:
    config['publicOrigin'] = origin
with open(target, 'w') as handle:
    json.dump(config, handle, indent=2)
    handle.write('\n')
PYTHON
chown "$service_user:$service_user" "$config"
chmod 0600 "$config"
state_root=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["stateRoot"])' "$config")

step initialize
cli=$prefix/bin/himawari
if [[ ! -e "$state_root" ]]; then
  runuser -u "$service_user" -- env -i HOME="$state_root" PATH="$node_prefix/bin:/usr/bin:/bin" LANG=C.UTF-8 "$cli" init --config "$config"
else
  echo "FIRST_INSTALL_STATE_ROOT_EXISTS $state_root"
fi

step secrets
secrets_target=$state_root/secrets
secrets_source=$seed/$state_root/secrets
[[ -d "$secrets_source" ]] || { echo "FIRST_INSTALL_SEED_SECRETS_MISSING" >&2; exit 1; }
install -d -m 0700 -o "$service_user" -g "$service_user" "$secrets_target"
for entry in "$secrets_source"/*; do
  name=$(basename "$entry")
  install -m 0600 -o "$service_user" -g "$service_user" "$entry" "$secrets_target/$name"
done
echo "FIRST_INSTALL_SECRET_NAMES $(ls "$secrets_target" | tr '\n' ' ')"

step service
unit=/etc/systemd/system/himawari-prod.service
cat > "$unit" <<UNIT
[Unit]
Description=Himawari production service
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=60s
StartLimitBurst=10

[Service]
Type=exec
User=$service_user
Group=$service_user
UMask=0022
WorkingDirectory=$state_root
Environment=PATH=$node_prefix/bin:/usr/bin:/bin
Environment=HOME=$state_root
Environment=LANG=C.UTF-8
UnsetEnvironment=TMPDIR
RuntimeDirectory=himawari
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ExecStart=$node_prefix/bin/node --no-global-search-paths $operations/pair-supervisor.mjs --prefix $prefix --config $config --handover-file $config_dir/handover.json
Restart=on-failure
RestartSec=10s
KillMode=mixed
KillSignal=SIGTERM
SendSIGKILL=yes
TimeoutStopSec=35s
StandardOutput=journal
StandardError=journal
SyslogIdentifier=himawari-prod

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable himawari-prod.service >/dev/null 2>&1
systemctl restart himawari-prod.service

step health
origin=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["publicOrigin"])' "$config")
host=${origin#*://}
host=${host%%/*}
socket_path=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["http"].get("listenSocketPath", ""))' "$config")
if [[ -n "$socket_path" ]]; then
  instance="$source_dir/scripts/delivery-mode/instances/${HIMAWARI_DEPLOY_INSTANCE:-andy-production}.json"
  python3 -I "$source_dir/scripts/operations/door/door.py" install --instance "$instance"
  python3 -I "$source_dir/scripts/operations/door/door.py" start --instance "$instance"
  ready_url="http://$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["door"]["listen"])' "$instance")/health/ready"
else
  ready_url="http://127.0.0.1:$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["http"]["listenPort"])' "$config")/health/ready"
fi
for attempt in $(seq 1 45); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $host" "$ready_url" || true)
  if [[ "$code" == 200 ]]; then
    echo "FIRST_INSTALL_OK revision=$full_revision prefix=$prefix"
    exit 0
  fi
  sleep 2
done
echo "FIRST_INSTALL_HEALTH_FAILED last_http=$code" >&2
journalctl -u himawari-prod.service -u himawari-door.service --no-pager -n 40 >&2 || true
exit 1
