#!/usr/bin/env bash
set -euo pipefail

usage() { echo "usage: clients/apple/scripts/sign-mac-driver.sh sign|check <app> <signing identity>" >&2; exit 2; }
[ "$#" -eq 3 ] || usage
action="$1"
app="$2"
identity="$3"
driver="$app/Contents/Helpers/cua-driver"
entitlements="$(cd "$(dirname "$0")/.." && pwd)/mac-driver/driver.entitlements"

[ -x "$driver" ] || { echo "MAC_DRIVER_NOT_EMBEDDED $driver" >&2; exit 1; }

sign() {
  local timestamp=--timestamp
  [ "$identity" != "-" ] || timestamp=--timestamp=none
  codesign --force --options runtime "$timestamp" --identifier win.siyi.himawari.mac.driver --entitlements "$entitlements" --sign "$identity" "$driver"
}

check() {
  local details held
  codesign --verify --strict "$driver" || return 1
  details="$(codesign -dvv "$driver" 2>&1)"
  grep -q '^Identifier=win.siyi.himawari.mac.driver$' <<<"$details" || return 1
  grep -q 'flags=.*runtime' <<<"$details" || return 1
  [ "$identity" = "-" ] || grep -q "^Authority=$identity" <<<"$details" || return 1
  held="$(codesign -d --entitlements - --xml "$driver" 2>/dev/null)"
  grep -q 'com.apple.security.automation.apple-events' <<<"$held" || return 1
  grep -q 'com.apple.security.device.screen-capture' <<<"$held" || return 1
}

case "$action" in
  sign) sign ;;
  check) check || { echo "MAC_DRIVER_SIGNATURE_WRONG $driver is not signed by $identity with its two entitlements" >&2; codesign -dvv "$driver" >&2 || true; exit 1; } ;;
  *) usage ;;
esac
