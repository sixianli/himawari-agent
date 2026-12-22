#!/usr/bin/env bash
set -euo pipefail

[ "$#" = 1 ] || [ "$#" = 2 ] || { echo "usage: prepare-hosted.sh <node> [saved packages directory]" >&2; exit 64; }
node_bin=$1
saved=${2:-}
[ -x "$node_bin" ] || { echo "CI_HOSTED_PREPARE_NODE_MISSING $node_bin" >&2; exit 64; }
[ "$(id -u)" = 0 ] || { echo "CI_HOSTED_PREPARE_NEEDS_ROOT" >&2; exit 65; }

export DEBIAN_FRONTEND=noninteractive
set_aside=/etc/apt/sources.list.d.not-ubuntu
mkdir -p "$set_aside"
for source in /etc/apt/sources.list.d/*; do
  [ -f "$source" ] || continue
  grep -qE 'archive\.ubuntu\.com|security\.ubuntu\.com|ports\.ubuntu\.com|apt-mirrors\.txt' "$source" || mv "$source" "$set_aside/"
done
archives=/var/cache/himawari-ci/archives
mkdir -p "$archives/partial"
cat > /etc/apt/apt.conf.d/99-ci-hosted <<APT
Acquire::http::Timeout "30";
Acquire::https::Timeout "30";
APT::Keep-Downloaded-Packages "true";
Dir::Cache::archives "$archives";
APT
sandbox_packages=(bubblewrap socat ripgrep apparmor-utils restic)
packages_from=saved
if [ -z "$saved" ] || ! bash scripts/ci/saved-packages.sh install "$saved" "$archives" "$node_bin"; then
  packages_from=network
  dpkg --configure -a || true
  for attempt in 1 2 3 4; do
    timeout -k 10 300 apt-get update -q -o Acquire::Languages=none -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 && break
    [ "$attempt" = 4 ] && { echo "CI_HOSTED_PREPARE_APT_UPDATE_FAILED after $attempt attempts" >&2; exit 100; }
    sleep $((attempt * 30))
  done
  if [ -n "$saved" ]; then
    names=$(bash scripts/ci/saved-packages.sh list "$saved" "$archives" "$node_bin" "${sandbox_packages[@]}")
  fi
  for attempt in 1 2 3; do
    timeout -k 10 300 apt-get install -y -q -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 --no-install-recommends "${sandbox_packages[@]}" && break
    [ "$attempt" = 3 ] && { echo "CI_HOSTED_PREPARE_APT_INSTALL_FAILED after $attempt attempts" >&2; exit 100; }
    dpkg --configure -a || true
    sleep $((attempt * 30))
  done
  for attempt in 1 2 3; do
    timeout -k 10 600 "$node_bin" node_modules/playwright/cli.js install-deps chromium && break
    [ "$attempt" = 3 ] && { echo "CI_HOSTED_PREPARE_BROWSER_DEPS_FAILED after $attempt attempts" >&2; exit 100; }
    sleep $((attempt * 30))
  done
  if [ -n "$saved" ]; then
    mapfile -t names <<< "$names"
    bash scripts/ci/saved-packages.sh keep "$saved" "$archives" "$node_bin" "${names[@]}"
  fi
fi

profile=/etc/apparmor.d/bwrap
cat > "$profile" <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
PROFILE
if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
  apparmor_parser -r "$profile"
fi

printf 'CI_HOSTED_PREPARED packages=%s bwrap=%s userns_restrict=%s\n' \
  "$packages_from" \
  "$(/usr/bin/bwrap --version | awk '{print $2}')" \
  "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo none)"
