#!/usr/bin/env bash
set -euo pipefail

[ "$#" = 1 ] || { echo "usage: prepare-hosted.sh <node>" >&2; exit 64; }
node_bin=$1
[ -x "$node_bin" ] || { echo "CI_HOSTED_PREPARE_NODE_MISSING $node_bin" >&2; exit 64; }
[ "$(id -u)" = 0 ] || { echo "CI_HOSTED_PREPARE_NEEDS_ROOT" >&2; exit 65; }

export DEBIAN_FRONTEND=noninteractive
set_aside=/etc/apt/sources.list.d.not-ubuntu
mkdir -p "$set_aside"
for source in /etc/apt/sources.list.d/*; do
  [ -f "$source" ] || continue
  grep -qE 'archive\.ubuntu\.com|security\.ubuntu\.com|ports\.ubuntu\.com|apt-mirrors\.txt' "$source" || mv "$source" "$set_aside/"
done
printf 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\n' > /etc/apt/apt.conf.d/99-ci-timeouts
for attempt in 1 2 3 4; do
  timeout -k 10 300 apt-get update -q -o Acquire::Languages=none -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 && break
  [ "$attempt" = 4 ] && { echo "CI_HOSTED_PREPARE_APT_UPDATE_FAILED after $attempt attempts" >&2; exit 100; }
  sleep $((attempt * 30))
done
for attempt in 1 2 3; do
  timeout -k 10 300 apt-get install -y -q -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 --no-install-recommends bubblewrap socat ripgrep apparmor-utils restic && break
  [ "$attempt" = 3 ] && { echo "CI_HOSTED_PREPARE_APT_INSTALL_FAILED after $attempt attempts" >&2; exit 100; }
  dpkg --configure -a || true
  sleep $((attempt * 30))
done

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

for attempt in 1 2 3; do
  timeout -k 10 600 "$node_bin" node_modules/playwright/cli.js install-deps chromium && break
  [ "$attempt" = 3 ] && { echo "CI_HOSTED_PREPARE_BROWSER_DEPS_FAILED after $attempt attempts" >&2; exit 100; }
  sleep $((attempt * 30))
done

printf 'CI_HOSTED_PREPARED bwrap=%s userns_restrict=%s\n' \
  "$(/usr/bin/bwrap --version | awk '{print $2}')" \
  "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo none)"
