#!/usr/bin/env bash
set -euo pipefail
label="$1"
warn_percent="$2"
started="${APPLE_JOB_STARTED:?APPLE_JOB_STARTED is not set}"
limit="${APPLE_JOB_MINUTES:?APPLE_JOB_MINUTES is not set}"
elapsed=$((($(date +%s) - started) / 60))
echo "APPLE_JOB_BUDGET at=$label elapsed=${elapsed}m limit=${limit}m warn=${warn_percent}%"
if [ $((elapsed * 100)) -ge $((limit * warn_percent)) ]; then
  echo "::warning title=apple/iphone 快到时限::${label}：已用 ${elapsed} 分钟，时限 ${limit} 分钟，超过 ${warn_percent}%。先查哪几条用例变慢（日志里搜 Test Case 的秒数），不要直接调大时限。"
fi
