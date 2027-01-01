#!/usr/bin/env bash
set -euo pipefail
hand="$(cd "$(dirname "$0")/.." && pwd)"
library="$1/src"
out="$2"
mkdir -p "$out/parts"
flags=(-O1 -w -D_GNU_SOURCE -DARDUINO=1 -DCONFIG_IDF_TARGET_ESP32S3=1 -DNIMBLE_CPP_ARDUINO_STRING_AVAILABLE=0
  -I"$hand/virtual/board" -I"$hand/virtual/board/include" -I"$library"
  -include nimconfig.h -include port.h)
export hand library out
part() {
  local from="$1" to
  to="$out/parts/$(printf '%s' "$from" | tr -c 'A-Za-z0-9' _).o"
  shift
  case "$from" in
    *.c) cc "$@" -c "$from" -o "$to" ;;
    *) c++ -std=gnu++20 -fpermissive "$@" -c "$from" -o "$to" ;;
  esac
}
export -f part
{
  find "$library/nimble/nimble/host/src" "$library/nimble/nimble/host/util" "$library/nimble/nimble/host/services/gap" \
    "$library/nimble/nimble/host/services/gatt" "$library/nimble/nimble/transport/src" "$library/nimble/ext/tinycrypt/src" -name '*.c'
  ls "$library/nimble/nimble/host/store/config/src/ble_store_config.c" "$library"/nimble/porting/nimble/src/{nimble_port,os_msys_init,os_mbuf,endian,mem,os_mempool}.c
  ls "$library"/*.cpp | grep -v NimBLEStream
  ls "$hand/virtual/board/system.cpp" "$hand/src/main.cpp"
} | xargs -P"$(nproc)" -I{} bash -c 'part "$@"' _ {} "${flags[@]}"
c++ -o "$out/board" "$out"/parts/*.o -lpthread
