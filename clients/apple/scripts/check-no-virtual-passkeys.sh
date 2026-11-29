#!/usr/bin/env bash
set -euo pipefail

app="${1:?usage: clients/apple/scripts/check-no-virtual-passkeys.sh <path to .app>}"
[ -d "$app" ] || { echo "VIRTUAL_PASSKEYS_NO_APP $app" >&2; exit 2; }
found="$(grep -rlaE 'VirtualPasskeys|HIMAWARI_VIRTUAL_PASSKEY_ORIGIN' "$app" || true)"
if [ -n "$found" ]; then
  echo "VIRTUAL_PASSKEYS_IN_BUILD the test-only virtual passkey authenticator is compiled into:" >&2
  echo "$found" | sed "s|^$app/||" >&2
  exit 1
fi
echo "VIRTUAL_PASSKEYS_ABSENT $(basename "$app")"
