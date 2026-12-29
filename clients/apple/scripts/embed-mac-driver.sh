#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app="$TARGET_BUILD_DIR/$WRAPPER_NAME"
if [ "${HIMAWARI_EMBED_MAC_DRIVER:-NO}" != "YES" ]; then
  rm -rf "$app/Contents/Helpers" "$app/Contents/Resources/ThirdParty/cua-driver"
  echo "MAC_DRIVER_LEFT_OUT this build does not carry the driver"
  exit 0
fi

ready="$DERIVED_FILE_DIR/mac-driver"
outside_xcode="$(printf '%s' "$PATH" | tr ':' '\n' | grep -v '/Contents/Developer/' | paste -sd: -)"
env -i HOME="$HOME" PATH="$outside_xcode:$HOME/.cargo/bin" "$here/ready-mac-driver.sh" "$here/../mac-driver/source.json" "${HIMAWARI_APPLE_CACHE:-$HOME/Library/Caches/himawari}/mac-driver" "$ready"
mkdir -p "$app/Contents/Helpers" "$app/Contents/Resources/ThirdParty"
rm -rf "$app/Contents/Resources/ThirdParty/cua-driver"
cp "$ready/cua-driver" "$app/Contents/Helpers/cua-driver"
cp -R "$ready/notices" "$app/Contents/Resources/ThirdParty/cua-driver"
identity="${EXPANDED_CODE_SIGN_IDENTITY:-}"
"$here/sign-mac-driver.sh" sign "$app" "${identity:--}"
