#!/usr/bin/env bash
set -uo pipefail

round="$1"
out="$RUNNER_TEMP/round"
stop="$RUNNER_TEMP/stop"
deadline="$RUNNER_TEMP/deadline"
rm -rf "$out"
mkdir -p "$out"
[ ! -e "$stop" ] || exit 0
[ -e "$deadline" ] || echo "$(($(date +%s) + 2400))" >"$deadline"
cd "$GITHUB_WORKSPACE"
if [ "$round" -gt 1 ]; then
  before="$(git rev-parse HEAD)"
  while [ "$(date +%s)" -lt "$(cat "$deadline")" ]; do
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
result=0
bash clients/apple/scripts/mac-driver-trial.sh "$out" >"$out/trial.log" 2>&1 || result=$?
pkill -x HimawariMac || true
pkill -x TextEdit || true
pkill -x Calculator || true
echo "ROUND_TRIAL exit=$result" | tee "$out/result.txt"
tail -60 "$out/trial.log"
exit 0
