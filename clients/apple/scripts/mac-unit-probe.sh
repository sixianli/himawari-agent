#!/usr/bin/env bash
set -uo pipefail

root="$1/clients/apple"
derived="$2"
project="$root/App/Himawari.xcodeproj"
machine="$(uname -m)"
packages="$derived-packages"
mkdir -p "$derived"
common=(-configuration Debug -destination "platform=macOS,arch=$machine" -derivedDataPath "$derived" -clonedSourcePackagesDirPath "$packages" ARCHS="$machine" ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO)
wanted="$(sed -n 's/^ *\.testTarget(name: "\([^"]*\)".*/\1/p; /\.testTarget($/{n;s/^ *name: "\([^"]*\)".*/\1/p;}' "$root/Package.swift" | sort -u)"
echo "PROBE_WANTED $(tr '\n' ' ' <<<"$wanted")"

workspace="$root/App/HimawariMac.xcworkspace"
mkdir -p "$workspace"
cat >"$workspace/contents.xcworkspacedata" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<Workspace version = "1.0">
   <FileRef location = "group:Himawari.xcodeproj"></FileRef>
   <FileRef location = "group:.."></FileRef>
</Workspace>
XML

list_targets() {
  local name="$1" log="$derived/$1.settings.log" started=$SECONDS
  shift
  "$@" "${common[@]}" -showBuildSettings >"$log" 2>&1
  local status=$?
  local found
  found="$(sed -n 's/^Build settings for action [a-z-]* and target "\{0,1\}\([^":]*\)"\{0,1\}:.*/\1/p' "$log" | sort -u)"
  local tests=0
  for target in $wanted; do grep -qx "$target" <<<"$found" && tests=$((tests + 1)); done
  echo "PROBE_LIST $name exit=$status seconds=$((SECONDS - started)) tests=$tests targets=$(tr '\n' ' ' <<<"$found" | cut -c1-600)"
  grep -iE "warning|error|testable|could not|missing" "$log" | sort -u | head -12
  [ "$tests" -eq "$(wc -w <<<"$wanted")" ]
}

try() {
  local name="$1" log="$derived/$1.build.log" started=$SECONDS
  shift
  rm -f "$derived"/Build/Products/*.xctestrun
  "$@" build-for-testing "${common[@]}" >"$log" 2>&1
  local status=$?
  local plan built count=0
  plan="$(find "$derived/Build/Products" -maxdepth 1 -name '*.xctestrun' 2>/dev/null | head -1)"
  built="$(find "$derived/Build/Products" -name '*.xctest' 2>/dev/null)"
  for target in $wanted; do [ -n "$plan" ] && grep -q "$target\.xctest" "$plan" && count=$((count + 1)); done
  echo "PROBE_BUILD $name exit=$status seconds=$((SECONDS - started)) tests=$count plan=$(basename "${plan:-none}") app=$(find "$derived/Build/Products" -maxdepth 2 -name HimawariMac.app | head -1)"
  sed "s#^#PROBE_BUNDLE #" <<<"$built" | head -12
  grep -E "warning: .*(test|scheme|target)|error:" "$log" | sort -u | head -20
  if [ "$status" -ne 0 ] || [ "$count" -ne "$(wc -w <<<"$wanted")" ]; then tail -25 "$log"; return 1; fi
  started=$SECONDS
  log="$derived/$name.test.log"
  xcodebuild test-without-building -xctestrun "$plan" -destination "platform=macOS,arch=$machine" -derivedDataPath "$derived" >"$log" 2>&1
  status=$?
  echo "PROBE_TEST $name exit=$status seconds=$((SECONDS - started)) bundles=$(grep -cE "Test Suite '[A-Za-z]+Tests\.xctest' passed" "$log")"
  grep -E "Executed [0-9]+ tests|Test run with" "$log" | sort | uniq -c | tail -20
  grep -E "error:|✘|\*\* TEST" "$log" | head -120
  return 0
}

cd "$root" || exit 1
xcodebuild -list -json -project "$project" 2>/dev/null | tr -d '\n ' | cut -c1-900 && echo
xcodebuild -list -json -workspace "$workspace" 2>/dev/null | tr -d '\n ' | cut -c1-1500 && echo
xcodebuild -list -json 2>/dev/null | tr -d '\n ' | cut -c1-1500 && echo

in_project=(xcodebuild -project "$project" -scheme HimawariMac)
in_workspace=(xcodebuild -workspace "$workspace" -scheme HimawariMac)
in_package=(xcodebuild -scheme HimawariKit-Package)
list_targets project "${in_project[@]}" build-for-testing
list_targets workspace "${in_workspace[@]}" build-for-testing
list_targets package "${in_package[@]}" build-for-testing

if try workspace "${in_workspace[@]}"; then exit 0; fi
if try package "${in_package[@]}"; then
  started=$SECONDS
  "${in_project[@]}" build "${common[@]}" >"$derived/app.log" 2>&1
  echo "PROBE_APP_AFTER_PACKAGE exit=$? seconds=$((SECONDS - started)) compiled=$(grep -c '^SwiftCompile ' "$derived/app.log")"
  grep -E "error:" "$derived/app.log" | head -10
fi
started=$SECONDS
swift test >"$derived/swift.log" 2>&1
echo "PROBE_SWIFT_TEST exit=$? seconds=$((SECONDS - started))"
exit 1
