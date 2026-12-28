#!/usr/bin/env bash
set -uo pipefail

for bundle in accessibility-audit-*.xcresult; do
  [ -e "$bundle" ] || continue
  xcrun xcresulttool get test-results tests --path "$bundle" --compact | python3 -c '
import json, sys
def walk(node):
    for child in node.get("children", []):
        if child.get("nodeType") == "Failure Message":
            print("A11Y_AUDIT_FAILURE", child.get("name", ""))
        walk(child)
for plan in json.load(sys.stdin).get("testNodes", []):
    walk(plan)
'
done | sort -u | head -200
exit 0
