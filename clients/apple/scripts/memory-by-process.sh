#!/usr/bin/env bash
set -u

count="${1:-20}"
top -l 1 -o mem -n "$count" -stats pid,mem,cmprs,command 2>/dev/null | awk '
function mb(value,   unit, number) {
  sub(/[+-]$/, "", value)
  unit = substr(value, length(value))
  number = substr(value, 1, length(value) - 1) + 0
  if (unit == "G") return number * 1024
  if (unit == "M") return number
  if (unit == "K") return number / 1024
  if (unit == "B") return number / 1048576
  return value / 1048576
}
listing && NF >= 4 {
  command = $4
  for (field = 5; field <= NF; field++) command = command "_" $field
  printf "%s %d %d %s\n", $1, mb($2), mb($3), command
}
$1 == "PID" { listing = 1 }
'
