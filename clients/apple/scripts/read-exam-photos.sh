#!/usr/bin/env bash
set -euo pipefail
apple="$(cd "$(dirname "$0")/.." && pwd)"
core="$apple/Sources/HimawariCore"
photos="$apple/../../test/fixtures/live-view-eval/photos"
built="$(mktemp -d)"
sed '/^public struct LivePictureLabel/,$d' "$core/LivePictures.swift" > "$built/LivePicture.swift"
swiftc -O -swift-version 6 -o "$built/read" \
  "$apple/scripts/read-exam-photos/main.swift" "$built/LivePicture.swift" \
  "$core/CapturedPicture.swift" "$core/SeenFrame.swift"
"$built/read" "$photos" "$1"
