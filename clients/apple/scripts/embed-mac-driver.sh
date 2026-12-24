#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app="$TARGET_BUILD_DIR/$WRAPPER_NAME"
if [ "${HIMAWARI_EMBED_MAC_DRIVER:-NO}" != "YES" ]; then
  rm -rf "$app/Contents/Helpers" "$app/Contents/Resources/ThirdParty/cua-driver"
  echo "MAC_DRIVER_LEFT_OUT this build does not carry the driver"
  exit 0
fi

fetched="$DERIVED_FILE_DIR/mac-driver"
"$here/fetch-mac-driver.sh" "$here/../mac-driver/pin.json" "${HIMAWARI_APPLE_CACHE:-$HOME/Library/Caches/himawari}/mac-driver" "$fetched"
mkdir -p "$app/Contents/Helpers" "$app/Contents/Resources/ThirdParty"
rm -rf "$app/Contents/Resources/ThirdParty/cua-driver"
cp "$fetched/cua-driver" "$app/Contents/Helpers/cua-driver"
cp -R "$fetched/notices" "$app/Contents/Resources/ThirdParty/cua-driver"
identity="${EXPANDED_CODE_SIGN_IDENTITY:-}"
"$here/sign-mac-driver.sh" sign "$app" "${identity:--}"
