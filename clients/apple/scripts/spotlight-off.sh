#!/usr/bin/env bash
set -u

[ "${GITHUB_ACTIONS:-}" = true ] || exit 0
before="$(mdutil -s / 2>&1 | tr '\n' ' ')"
sudo mdutil -a -i off >/dev/null 2>&1
status=$?
after="$(mdutil -s / 2>&1 | tr '\n' ' ')"
echo "IOS_SPOTLIGHT_OFF exit=$status before=[$before] after=[$after]"
