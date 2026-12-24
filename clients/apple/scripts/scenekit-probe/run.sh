#!/usr/bin/env bash
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; avatar="$1"; out="$2"; mkdir -p "$out/crashes"
build() {
  local name="$1" dir="$out/src-$1"; mkdir -p "$dir"; cp "$avatar"/*.swift "$here/main.swift" "$here/shim.swift" "$dir/"
  case "$name" in
    old) ;;
    *) python3 -I "$here/patch.py" "$dir/AvatarScene.swift" "$name" || return 1 ;;
  esac
  xcrun swiftc -swift-version 5 -O -g -target "$(uname -m)-apple-macosx15.0" "$dir"/*.swift -o "$out/probe-$name" || echo "BUILD_FAILED $name"
}
for name in old commit flush; do build "$name" & done; wait
for name in old commit flush; do
  [ -x "$out/probe-$name" ] || continue
  for mode in pending threads handover view; do
    [ "$mode" = pending ] && rounds="1 2 3" || rounds="1 2"
    for round in $rounds; do
      "$out/probe-$name" "$mode" 14 >"$out/$name-$mode-$round.txt" 2>&1 & pid=$!
      if [ "$mode" != pending ]; then sleep 4; sample "$pid" 3 -file "$out/$name-$mode-$round.sample" >/dev/null 2>&1; fi
      wait "$pid"; code=$?
      queue="$(grep -c 'main-thread-implicit-transaction-flush' "$out/$name-$mode-$round.sample" 2>/dev/null || true)"
      echo "PROBE $name $mode round=$round exit=$code flush_queue_threads=${queue:-} $(tr '\n' ' ' <"$out/$name-$mode-$round.txt" | cut -c1-400)"
    done
  done
done
sleep 15
cp ~/Library/Logs/DiagnosticReports/probe-* "$out/crashes/" 2>/dev/null
ls "$out/crashes"
rm -rf "$out"/probe-*.dSYM
