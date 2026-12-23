#!/usr/bin/env bash
set -euo pipefail

usage() { echo "usage: clients/apple/scripts/fetch-mac-driver.sh <pin.json> <cache directory> <output directory>" >&2; exit 2; }
[ "$#" -eq 3 ] || usage
pin="$1"
cache="$2"
out="$3"

field() {
  /usr/bin/env python3 -I -c 'import json,sys
value = json.load(open(sys.argv[1]))[sys.argv[2]]
print("\n".join(value) if isinstance(value, list) else value)' "$pin" "$1"
}

version="$(field version)"
url="$(field url)"
sha256="$(field sha256)"
root="$(field root)"
executable="$(field executable)"
notices="$(field notices)"

matches() { [ -f "$1" ] && [ "$(shasum -a 256 "$1" | cut -d ' ' -f 1)" = "$sha256" ]; }

archive="$cache/$sha256.tar.gz"
mkdir -p "$cache"
if ! matches "$archive"; then
  download="$(mktemp "$cache/download.XXXXXX")"
  trap 'rm -f "$download"' EXIT
  curl --fail --silent --show-error --location --retry 5 --retry-all-errors --connect-timeout 20 --max-time 300 --output "$download" "$url" || {
    echo "MAC_DRIVER_DOWNLOAD_FAILED $url" >&2
    exit 1
  }
  matches "$download" || {
    echo "MAC_DRIVER_CHECKSUM_MISMATCH $url is $(shasum -a 256 "$download" | cut -d ' ' -f 1), $pin says $sha256" >&2
    exit 1
  }
  mv "$download" "$archive"
fi

unpacked="$(mktemp -d "$cache/unpack.XXXXXX")"
trap 'rm -rf "$unpacked" "${download:-}"' EXIT
tar -xzf "$archive" -C "$unpacked"
rm -rf "$out"
mkdir -p "$out/notices"
[ -f "$unpacked/$root/$executable" ] || { echo "MAC_DRIVER_NO_EXECUTABLE $root/$executable is not in $url" >&2; exit 1; }
cp "$unpacked/$root/$executable" "$out/cua-driver"
chmod 755 "$out/cua-driver"
while IFS= read -r notice; do
  [ -f "$unpacked/$root/$notice" ] || { echo "MAC_DRIVER_NO_NOTICE $root/$notice is not in $url" >&2; exit 1; }
  cp "$unpacked/$root/$notice" "$out/notices/$notice"
done <<<"$notices"
echo "MAC_DRIVER_READY cua-driver $version $sha256"
