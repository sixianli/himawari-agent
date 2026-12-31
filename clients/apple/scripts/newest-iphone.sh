#!/usr/bin/env bash
set -euo pipefail

xcrun simctl list devices available --json | python3 -c '
import json, re, sys
runtimes = json.load(sys.stdin)["devices"]
def version(key):
    return [int(part) for part in re.findall(r"\d+", key.rsplit(".", 1)[-1])]
found = []
for key, devices in runtimes.items():
    if ".SimRuntime.iOS-" not in key:
        continue
    for device in devices:
        model = re.fullmatch(r"iPhone (\d+) Pro", device["name"])
        if model:
            found.append((version(key), int(model.group(1)), device["udid"]))
if not found:
    names = sorted({device["name"] for devices in runtimes.values() for device in devices})
    sys.exit("NEWEST_IPHONE_MISSING no plain iPhone Pro simulator among: " + ", ".join(names))
print(max(found)[2])
'
