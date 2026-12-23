#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
. "$root/scripts/xcode-cache.sh"
[ "$#" -eq 1 ] || { echo "usage: clients/apple/scripts/mac-driver-trial.sh <output directory>" >&2; exit 2; }
[ "${GITHUB_ACTIONS:-}" = "true" ] || { echo "MAC_DRIVER_TRIAL_NOT_HERE this script grants itself control of the machine, so it runs only on a throwaway GitHub Mac" >&2; exit 2; }
mkdir -p "$1"
out="$(cd "$1" && pwd)"
limit="${HIMAWARI_TRIAL_SECONDS:-420}"
bundle_id=win.siyi.himawari.mac

trap himawari_release_lock EXIT
himawari_lock_derived_data mac
derived="$himawari_locked_derived"
xcodebuild -project "$root/App/Himawari.xcodeproj" -scheme HimawariMac -configuration Debug \
  -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$derived" \
  ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- PROVISIONING_PROFILE_SPECIFIER= HIMAWARI_MAC_ENTITLEMENTS= \
  HIMAWARI_EMBED_MAC_DRIVER=YES build >"$out/build.log" 2>&1 || {
  grep -E "error:|MAC_DRIVER_" "$out/build.log" | head -40 >&2 || true
  tail -40 "$out/build.log" >&2
  echo "MAC_DRIVER_TRIAL_BUILD_FAILED" >&2
  exit 1
}
app="$derived/Build/Products/Debug/HimawariMac.app"
"$root/scripts/sign-mac-driver.sh" check "$app" -
codesign --verify --deep --strict "$app"
echo "MAC_DRIVER_TRIAL_BUILT $(sw_vers -productVersion)"

grants="/Library/Application Support/com.apple.TCC/TCC.db"
for service in kTCCServiceAccessibility kTCCServiceScreenCapture; do
  sudo sqlite3 "$grants" "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, flags) VALUES ('$service', '$bundle_id', 0, 2, 4, 1, 'UNUSED', 0);"
done
approvals="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
plutil -p "$approvals" || true
/usr/bin/python3 -I - "$approvals" "$bundle_id" "$app/Contents/MacOS/HimawariMac" <<'P'
import copy, datetime, os, plistlib, sys
path, bundle_id, executable = sys.argv[1:]
approvals = plistlib.load(open(path, "rb")) if os.path.exists(path) else {}
later = datetime.datetime.now() + datetime.timedelta(days=300)
sample = next(iter(approvals.values()), later)
for name in (bundle_id, executable):
    if isinstance(sample, dict):
        approvals[name] = {key: later if isinstance(value, datetime.datetime) else copy.copy(value) for key, value in sample.items()}
    else:
        approvals[name] = later
os.makedirs(os.path.dirname(path), exist_ok=True)
plistlib.dump(approvals, open(path, "wb"))
P
killall replayd 2>/dev/null || true
sudo killall tccd 2>/dev/null || true

(
  shot=0
  while :; do
    shot=$((shot + 1))
    screencapture -x "$out/screen-$(printf '%03d' "$shot").png" 2>/dev/null || true
    sleep 3
  done
) &
camera=$!
trap 'kill "$camera" 2>/dev/null || true; himawari_release_lock' EXIT

open -n "$app" --stdout "$out/app.log" --stderr "$out/app.log" --args -HimawariMacTrial "$out" -HimawariMacTrialTypes
waited=0
until [ -s "$out/report.json" ]; do
  [ "$waited" -lt "$limit" ] || {
    tail -40 "$out/app.log" >&2 || true
    echo "MAC_DRIVER_TRIAL_NO_REPORT after ${limit}s" >&2
    exit 1
  }
  sleep 2
  waited=$((waited + 2))
done
sleep 2
cat "$out/report.json"
/usr/bin/python3 -I "$root/scripts/mac-driver-trial-verdict.py" "$out/report.json"
