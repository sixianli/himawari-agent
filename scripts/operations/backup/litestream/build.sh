#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output="${1:?usage: build.sh <output folder>}"
mkdir -p "$output"
output="$(cd "$output" && pwd)"

pin() {
  python3 -I -c 'import json, sys
value = json.load(open(sys.argv[1], encoding="utf-8"))["litestream"]
for key in sys.argv[2].split("."):
    value = value[key]
print(value)' "$here/../pins.json" "$1"
}

upstream="$(pin upstream)"
version="$(pin version)"
work="$(mktemp -d)"
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
export GOTOOLCHAIN="$(pin toolchain)" GOFLAGS="-buildvcs=false -trimpath" CGO_ENABLED=0

source="$(cd "$work" && go mod download -json "github.com/benbjohnson/litestream@v$upstream" | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["Dir"])')"
cp -R "$source" "$work/source"
chmod -R u+w "$work/source"
cd "$work/source"
for change in "$here"/*.patch; do
  patch --batch --fuzz=0 -p1 < "$change"
done

for arch in $(python3 -I -c 'import json, sys; print(*json.load(open(sys.argv[1], encoding="utf-8"))["litestream"]["sha256"])' "$here/../pins.json"); do
  GOOS=linux GOARCH="$arch" go build -ldflags "-s -w -buildid= -X main.Version=$version" -o "$output/litestream-$version-linux-$arch" ./cmd/litestream
done
go test -run 'WALReset|Snapshot|Continuity' .
(cd "$output" && sha256sum litestream-*)
