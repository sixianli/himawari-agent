#!/usr/bin/env bash
set -euo pipefail

usage() { echo "usage: clients/apple/scripts/build-mac-driver.sh <source.json> <output directory>" >&2; exit 2; }
[ "$#" -eq 2 ] || usage
source="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
mkdir -p "$2"
out="$(cd "$2" && pwd)"

field() { /usr/bin/env python3 -I -c 'import json,sys
print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$source" "$1"; }

name="$(field name)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
commit="$(field commit)"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "MAC_DRIVER_NOT_ONE_COMMIT $commit is not a full commit id" >&2; exit 1; }
git init --quiet "$work/code"
git -C "$work/code" fetch --quiet --depth 1 "$(field repository)" "$commit"
git -C "$work/code" checkout --quiet "$commit"
git -C "$work/code" apply "$(dirname "$source")/$(field patch)"

workspace="$work/code/$(field workspace)"
(cd "$workspace" && MACOSX_DEPLOYMENT_TARGET="$(field deploymentTarget)" cargo build --locked --release --package "$(field package)" --target "$(field target)")

root="$name"
mkdir -p "$work/$root"
cp "$workspace/target/$(field target)/release/$(field package)" "$work/$root/"
/usr/bin/env python3 -I -c 'import json,sys
for name, path in json.load(open(sys.argv[1]))["notices"].items(): print(name, path)' "$source" | while read -r notice path; do
  cp "$work/code/$path" "$work/$root/$notice"
done
tar -czf "$out/$name.tar.gz" -C "$work" "$root"
shasum -a 256 "$out/$name.tar.gz"
