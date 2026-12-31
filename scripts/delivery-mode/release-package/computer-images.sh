#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source="$(cd "$here/../../.." && pwd)"
refuse() { echo "COMPUTER_IMAGES_REFUSED $1: ${2:-}" >&2; exit 1; }
[[ "$#" == 1 ]] || { echo "usage: bash computer-images.sh <computer-images.json to write>" >&2; exit 64; }
target="$1"
place=packages/runtime-sandbox/computer-image
setting() { /usr/bin/python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["image"][sys.argv[2]])' "$source/scripts/operations/computers/settings.json" "$1"; }
registry="$(setting registry)"
arch="$(dpkg --print-architecture)"
content="$(git -C "$source" rev-parse "HEAD:$place" "HEAD:scripts/delivery-mode/release-package/computer-images.sh")" || refuse CONTENT_UNKNOWN "$place"
content="$(sha256sum <<< "$content" | cut -c1-40)"
work="$(mktemp -d)"
builder="computer-images-$$"
trap 'docker buildx rm "$builder" > /dev/null 2>&1 || true; rm -rf "$work"' EXIT
trap 'exit 143' TERM

digest_of() { docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$1" 2> "$work/inspect.log"; }

make_image() {
  local name="$1" stage="$2"
  docker buildx inspect "$builder" > /dev/null 2>&1 || docker buildx create --name "$builder" --driver docker-container > /dev/null || refuse BUILDER_FAILED "$builder"
  docker buildx build --builder "$builder" --platform "linux/$arch" --target "$stage" --provenance=false --sbom=false \
    --cache-from "type=registry,ref=$name:newest-$arch" --cache-to type=inline \
    --tag "$name:$content-$arch" --tag "$name:newest-$arch" --push --progress plain "$source/$place" > "$work/build.log" 2>&1 \
    || { tail -n 60 "$work/build.log" >&2; refuse BUILD_FAILED "$stage"; }
}

declare -A references
for stage in computer project; do
  [[ "$stage" == computer ]] && name="$registry/$(setting repository)" || name="$registry/$(setting projectRepository)"
  began=$SECONDS
  how=reused
  if ! digest="$(digest_of "$name:$content-$arch")"; then
    how=made
    make_image "$name" "$stage"
    digest="$(digest_of "$name:$content-$arch")" || refuse PUSHED_IMAGE_UNREADABLE "$(tail -n 3 "$work/inspect.log")"
  fi
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || refuse DIGEST_INVALID "$name $digest"
  mkdir -p "$work/nobody"
  DOCKER_CONFIG="$work/nobody" docker buildx imagetools inspect "$name@$digest" > /dev/null 2> "$work/inspect.log" \
    || refuse IMAGE_NOT_PUBLIC "production fetches $name@$digest without an account and could not: $(tail -n 3 "$work/inspect.log")"
  references[$stage]="$name@$digest"
  echo "COMPUTER_IMAGE $how $stage ${references[$stage]} $((SECONDS - began))s"
done
/usr/bin/python3 -I -c 'import json, sys
content, computer, project = sys.argv[2:]
open(sys.argv[1], "w").write(json.dumps({"schemaVersion": 1, "content": content, "computer": computer, "project": project}, indent=2) + "\n")' "$target" "$content" "${references[computer]}" "${references[project]}"
