#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
. "$root/scripts/xcode-cache.sh"
out="$himawari_apple_cache/ui-review/mac-latest"
log="$himawari_apple_cache/ui-review/mac-build.log"

products=""

while [ $# -gt 0 ]; do
  case "$1" in
    --out) [ $# -ge 2 ] || { echo "usage: clients/apple/scripts/mac-ui-review.sh [--products DIR] [--out DIR]" >&2; exit 2; }; out="$2"; shift 2 ;;
    --products) [ $# -ge 2 ] || { echo "usage: clients/apple/scripts/mac-ui-review.sh [--products DIR] [--out DIR]" >&2; exit 2; }; products="$2"; shift 2 ;;
    *) echo "usage: clients/apple/scripts/mac-ui-review.sh [--products DIR] [--out DIR]" >&2; exit 2 ;;
  esac
done

if [ -z "$products" ]; then
  trap himawari_release_lock EXIT
  himawari_lock_derived_data mac
  derived="$himawari_locked_derived"
  mkdir -p "$(dirname "$log")"
  xcodebuild -project "$root/App/Himawari.xcodeproj" -scheme HimawariMac -configuration Debug -destination "platform=macOS" -derivedDataPath "$derived" CODE_SIGNING_ALLOWED=NO build >"$log" 2>&1 || {
    tail -40 "$log" >&2
    echo "MAC_UI_REVIEW_FAILED build; full log: $log" >&2
    exit 1
  }
  products="$derived/Build/Products/Debug"
fi
app="$products/HimawariMac.app/Contents/MacOS/HimawariMac"
[ -x "$app" ] || { echo "MAC_UI_REVIEW_FAILED no app at $app" >&2; exit 1; }
rm -rf "$out"
mkdir -p "$out"
"$app" -HimawariMacDemo "$out" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN
scenes=$(sed -nE 's/^ *case [a-zA-Z]+ = "([^"]+)"$/\1/p' "$root/Sources/HimawariMacUI/MacDemoScenes.swift")
missing=0
for appearance in light dark; do
  for scene in $scenes; do
    [ -s "$out/$scene-$appearance.png" ] || { echo "MAC_UI_REVIEW_MISSING $scene-$appearance.png" >&2; missing=1; }
  done
done
for edge in none hidden; do
  mkdir -p "$out/title-bar-$edge"
  HIMAWARI_MAC_TITLE_BAR=1 HIMAWARI_MAC_EDGE="$edge" "$app" -HimawariMacWindows "$out/title-bar-$edge" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN &
  probe=$!
  for _ in $(seq 1 180); do kill -0 "$probe" 2>/dev/null || break; sleep 1; done
  kill "$probe" 2>/dev/null || true
done
exit 0
mkdir -p "$out/windows"
"$app" -HimawariMacWindows "$out/windows" -AppleLanguages "(zh-Hans)" -AppleLocale zh_CN &
running=$!
for _ in $(seq 1 "${HIMAWARI_MAC_WINDOWS_SECONDS:-420}"); do kill -0 "$running" 2>/dev/null || break; sleep 1; done
if kill -0 "$running" 2>/dev/null; then
  screencapture -x "$out/windows/stuck.png" || true
  kill "$running" 2>/dev/null || true
  echo "MAC_WINDOWS_STUCK see windows/stuck.png" >&2
  missing=1
fi
[ -s "$out/windows/expected.txt" ] || { echo "MAC_WINDOWS_MISSING expected.txt" >&2; exit 1; }
while IFS= read -r shot || [ -n "$shot" ]; do
  [ -s "$out/windows/$shot" ] || { echo "MAC_WINDOWS_MISSING $shot" >&2; missing=1; }
done <"$out/windows/expected.txt"
[ "$missing" -eq 0 ] || exit 1
echo "MAC_UI_REVIEW_DONE $out"
