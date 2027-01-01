#!/usr/bin/env bash
set -euo pipefail

xcrun simctl list runtimes available --json | python3 -c '
import json, re, sys
runtimes = [runtime for runtime in json.load(sys.stdin)["runtimes"] if ".SimRuntime.iOS-" in runtime["identifier"]]
found = []
for runtime in runtimes:
    for device in runtime.get("supportedDeviceTypes", []):
        model = re.fullmatch(r"iPhone (\d+)e", device["name"])
        if model:
            version = [int(part) for part in runtime["version"].split(".")]
            found.append((version, int(model.group(1)), device["identifier"], runtime["identifier"]))
if not found:
    names = sorted({device["name"] for runtime in runtimes for device in runtime.get("supportedDeviceTypes", [])})
    sys.exit("REVIEW_IPHONE_MISSING no installed iOS simulator can run a 390 pt wide iPhone; add one in Xcode > Settings > Components. It can run: " + ", ".join(names))
print(*max(found)[2:])
'
