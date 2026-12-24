#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
bash "$root/scripts/scenekit-probe/run.sh" "$root/Sources/HimawariDesign/Avatar" "$1"
