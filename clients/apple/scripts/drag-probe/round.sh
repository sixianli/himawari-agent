#!/usr/bin/env bash
set -uo pipefail

round="$1"
root="$GITHUB_WORKSPACE"
out="$RUNNER_TEMP/round"
derived="$RUNNER_TEMP/mac"
stop="$RUNNER_TEMP/stop"
rm -rf "$out"
mkdir -p "$out"
[ ! -e "$stop" ] || exit 0
cd "$root"
if [ "$round" -gt 1 ]; then
  before="$(git rev-parse HEAD)"
  for _ in $(seq 1 60); do
    git fetch -q --depth=1 origin "$GITHUB_REF_NAME" && [ "$(git rev-parse FETCH_HEAD)" != "$before" ] && break
    sleep 10
  done
  if [ "$(git rev-parse FETCH_HEAD)" = "$before" ]; then
    echo "ROUND_NO_NEW_COMMIT" | tee "$out/result.txt"
    touch "$stop"
    exit 0
  fi
  git checkout -q --detach FETCH_HEAD
fi
if git log -1 --format=%B | grep -q '^Mac-round: stop$'; then
  echo "ROUND_STOPPED" | tee "$out/result.txt"
  touch "$stop"
  exit 0
fi
git rev-parse HEAD >"$out/commit.txt"
tests=0
sed 's/^log="$(mktemp)"$/log="$ROUND_RAW_LOG"/' clients/apple/scripts/mac-app-and-unit-tests.sh >"$RUNNER_TEMP/tests-with-log.sh"
rm -rf "$derived/Logs/Test"
ROUND_RAW_LOG="$out/raw.log" bash "$RUNNER_TEMP/tests-with-log.sh" "$root" "$derived" >"$out/tests.log" 2>&1 || tests=$?
grep -E "error:|✘|failed" "$out/tests.log" | sort -u | head -150 >"$out/errors.txt"
for result in "$derived"/Logs/Test/*.xcresult; do
  [ -e "$result" ] && xcrun xcresulttool export attachments --path "$result" --output-path "$out/attachments" >/dev/null 2>&1
done
echo "ROUND_TESTS exit=$tests" | tee "$out/result.txt"
app="$derived/Build/Products/Debug"
if grep -q MAC_APP_BUILT "$out/tests.log"; then
  shots=0
  bash clients/apple/scripts/mac-ui-review.sh --products "$app" --out "$out/screens" >"$out/screens.log" 2>&1 || shots=$?
  echo "ROUND_SCREENS exit=$shots" | tee -a "$out/result.txt"
fi
if [ "$tests" -eq 0 ] && [ ! -e "$RUNNER_TEMP/proved" ]; then
  python3 - <<'P'
import re
def change(path, before, after):
    text = open(path).read()
    assert text.count(before) == 1, path
    open(path, "w").write(text.replace(before, after))
change("clients/apple/Sources/HimawariDesign/SystemCopy.swift", "    public static func write(_ text: String) {\n", "    public static func write(_ text: String) {\n        if text.count > 0 { return }\n")
change("clients/apple/Sources/HimawariChat/ChatView.swift", "        side.open(.steps(steps))\n", "")
change("clients/apple/Sources/HimawariChat/Mac/MacAttaching.swift", "                    let incoming = providers.compactMap(Incoming.init)\n", "                    let incoming: [Incoming] = []\n")
P
  xcodebuild test -workspace clients/apple/App/HimawariMac.xcworkspace -scheme HimawariMac -configuration Debug -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$derived" ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO -only-testing:HimawariMacUITests/MacChatUseTests >"$out/without.log" 2>&1
  echo "ROUND_WITHOUT_THE_FIXES exit=$? (three tests must fail)" | tee -a "$out/result.txt"
  grep -E "✘|✔|error:" "$out/without.log" | sort -u | head -60 >"$out/without.txt"
  git checkout -q -- clients/apple/Sources
  touch "$RUNNER_TEMP/proved"
fi
exit 0
