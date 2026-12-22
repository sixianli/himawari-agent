#!/usr/bin/env bash
set -euo pipefail

usage="usage: saved-packages.sh install|list|keep <directory> <apt archives> <node> [package...]"
[ "$#" -ge 4 ] || { echo "$usage" >&2; exit 64; }
action=$1 saved=$2 archives=$3 node_bin=$4
shift 4
lists=${CI_APT_LISTS:-/var/lib/apt/lists}
browser_packages() {
  "$node_bin" node_modules/playwright/cli.js install-deps --dry-run chromium
}

case "$action" in
  install)
    [ -s "$saved/names" ] || { echo "CI_SAVED_PACKAGES none in $saved"; exit 1; }
    cp "$saved"/lists/* "$lists/"
    cp "$saved"/archives/*.deb "$archives/"
    mapfile -t names < "$saved/names"
    timeout -k 10 180 apt-get install -y -q --no-download --no-install-recommends "${names[@]}"
    browser_packages
    echo "CI_SAVED_PACKAGES installed ${#names[@]} without the network"
    ;;
  list)
    printf '%s\n' "$@"
    { browser_packages || true; } | sed -n 's/^  //p'
    ;;
  keep)
    rm -rf "$saved"
    mkdir -p "$saved/lists" "$saved/archives"
    find "$lists" -maxdepth 1 -type f ! -name lock -exec cp -t "$saved/lists" {} +
    find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$saved/archives" {} +
    printf '%s\n' "$@" > "$saved/names"
    chown -R "${SUDO_UID:-0}:${SUDO_GID:-0}" "$saved"
    echo "CI_SAVED_PACKAGES kept $(find "$saved/archives" -name '*.deb' | wc -l) archives for ${#} names"
    ;;
  *)
    echo "$usage" >&2
    exit 64
    ;;
esac
