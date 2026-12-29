#!/usr/bin/env bash
set -euo pipefail

usage() { echo "usage: clients/apple/scripts/ready-mac-driver.sh <source.json> <cache directory> [<output directory>]" >&2; exit 2; }
[ "$#" -eq 2 ] || [ "$#" -eq 3 ] || usage
here="$(cd "$(dirname "$0")" && pwd)"
source="$1"
cache="$2"
out="${3:-}"

field() { /usr/bin/env python3 -I -c 'import json,sys
value = json.load(open(sys.argv[1]))[sys.argv[2]]
print("\n".join(value) if isinstance(value, dict) else value)' "$source" "$1"; }
sum() { shasum -a 256 "$1" | cut -d ' ' -f 1; }

name="$(field name)"
package="$(field package)"
notices="$(field notices)"
recipe="$(cat "$source" "$(dirname "$source")/$(field patch)" "$here/build-mac-driver.sh" | shasum -a 256 | cut -d ' ' -f 1)"
archive="$cache/$recipe.tar.gz"
matches() { [ -f "$archive" ] && [ -f "$archive.sha256" ] && [ "$(sum "$archive")" = "$(cat "$archive.sha256")" ]; }

mkdir -p "$cache"
work="$(mktemp -d "$cache/work.XXXXXX")"
trap 'rm -rf "$work"' EXIT
if matches; then
  echo "MAC_DRIVER_FROM_CACHE $name"
else
  rm -f "$archive" "$archive.sha256"
  "$here/build-mac-driver.sh" "$source" "$work/built"
  sum "$work/built/$name.tar.gz" >"$work/sha256"
  mv "$work/built/$name.tar.gz" "$archive"
  mv "$work/sha256" "$archive.sha256"
fi
echo "MAC_DRIVER_READY $name $(cat "$archive.sha256")"
[ -n "$out" ] || exit 0

tar -xzf "$archive" -C "$work"
rm -rf "$out"
mkdir -p "$out/notices"
cp "$work/$name/$package" "$out/cua-driver"
chmod 755 "$out/cua-driver"
while IFS= read -r notice; do
  cp "$work/$name/$notice" "$out/notices/$notice"
done <<<"$notices"
