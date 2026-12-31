#!/usr/bin/env bash
set -uo pipefail

[ "$#" -eq 3 ] || { echo "usage: audit-scenes.sh <derived data directory> <simulator udid> <file with one batch of scenes per line>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
udid="$2"
xctestrun="$(find "$1/Build/Products" -maxdepth 1 -name 'Himawari_*.xctestrun' | head -1)"
[ -n "$xctestrun" ] || { echo "A11Y_AUDIT_NO_BUILD $1" >&2; exit 1; }
failed=0
index=0
longest=0
: >accessibility-audit.log
while IFS= read -r chunk; do
  index=$((index + 1))
  if [ -n "${AUDIT_MINUTES:-}" ] && [ "$index" -gt 1 ] && [ $((SECONDS + longest)) -gt $((AUDIT_MINUTES * 60)) ]; then
    echo "A11Y_AUDIT_LEFT $chunk" | tee -a accessibility-audit.log
    continue
  fi
  began=$SECONDS
  for attempt in 1 2; do
    echo "第 $index 批（第 $attempt 次）：$chunk"
    TEST_RUNNER_HIMAWARI_AUDIT_ONLY="$chunk" xcodebuild test-without-building \
      -xctestrun "$xctestrun" \
      -destination "id=$udid" \
      -only-testing:HimawariUITests/AccessibilityAuditTests \
      -resultBundlePath "accessibility-audit-$index-$attempt.xcresult" </dev/null 2>&1 \
      | tee chunk.log \
      | tee -a accessibility-audit.log \
      | grep --line-buffered -E 'A11Y_AUDIT_|error:|Test Case .* (passed|failed)|\*\* TEST'
    status="${PIPESTATUS[0]}"
    if [ "$status" -eq 0 ]; then break; fi
    if grep -q "accessibility issues, App/UITests/accessibility-baseline.json allows" chunk.log; then failed=1; break; fi
    if grep -q "testEveryDemoScene\]' passed" chunk.log; then
      echo "A11Y_AUDIT_CHECK_FAILED 第 $index 批的画面都审过、没超登记，是审计量法自己的检查没过，重跑也一样：$(grep -oE "AccessibilityAuditTests test[A-Za-z]+\]' failed" chunk.log | grep -oE 'test[A-Za-z]+' | sort -u | tr '\n' ' ')"
      failed=1
      break
    fi
    echo "A11Y_AUDIT_INFRASTRUCTURE_FAILURE 第 $index 批没有审出问题就中断了（模拟器卡住或截图超时），$([ "$attempt" = 1 ] && echo 重启模拟器再试一次 || echo 记为失败)"
    if [ "$attempt" = 2 ]; then failed=1; fi
    xcrun simctl shutdown "$udid"
    xcrun simctl bootstatus "$udid" -b
    "$here/pause-simulator-push-daemon.sh" "$udid"
  done
  if [ $((SECONDS - began)) -gt "$longest" ]; then longest=$((SECONDS - began)); fi
done <"$3"
exit "$failed"
