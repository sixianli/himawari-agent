#!/bin/bash
set -uo pipefail
umask 022
if [[ "$#" -ne 2 ]]; then
  echo "usage: build-package.sh <tools> <package.tar>" >&2
  echo "  Run in a clean checkout of the commit to package, with its dependencies installed." >&2
  exit 64
fi
here="$(cd "$(dirname "$0")" && pwd)"
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
  exec env -i HOME="$HOME" PATH=/usr/bin:/bin LANG=C.UTF-8 bash "$here/build-package.sh" "$@"
fi
fail() { echo "PACKAGE_BUILD_FAILED $1" >&2; exit "${2:-1}"; }
tools="$(cd "$1" 2> /dev/null && pwd)" || fail "TOOLS_MISSING $1" 2
[[ -x "$tools/bin/node" ]] || fail "TOOLS_MISSING $tools/bin/node" 2
source="$(git rev-parse --show-toplevel)" || fail SOURCE_MISSING 3
cd "$source" || fail SOURCE_MISSING 3
[[ "$here" == "$source/scripts/delivery-mode/release-package" ]] || fail "SCRIPTS_FROM_ELSEWHERE $here" 3
revision="$(git rev-parse HEAD)"
tree="$(git rev-parse 'HEAD^{tree}')"
base="$(git merge-base HEAD origin/main)" || fail BASE_UNKNOWN 64
[[ "$base" != "$revision" ]] || base="$(git rev-parse --verify --quiet 'HEAD^1')" || fail BASE_UNKNOWN 64
package="$(realpath -m "$2")"
[[ ! -e "$package" ]] || fail "PACKAGE_EXISTS $package" 2
export PATH="$tools/bin:/usr/bin:/bin" HIMAWARI_CI_TOOLS="$tools" HIMAWARI_CI_PYTHON="$tools/python/python/bin/python3"
arch="$(node -p process.arch)"
out="$(realpath "$(mktemp -d "${TMPDIR:-/tmp}/release-package-XXXXXX")")"
export PLAYWRIGHT_BROWSERS_PATH="$out/no-browsers"
scratch="$(mktemp -d /tmp/hXXXX)"
chmod 700 "$scratch"
report=".ci-output/release-package-$$"
collecting=
images=
trap 'for part in $collecting $images; do { kill -- "-$part"; wait "$part"; } 2> /dev/null; done; rm -rf "$out" "$scratch" "$source/$report"' EXIT
since=$SECONDS
checks=()
passed() {
  echo "PACKAGE_BUILD_STEP $1 $((SECONDS - since))s"
  since=$SECONDS
  checks+=(--check "$1")
}
mkdir -p "$out/materials" "$(dirname "$package")"

[[ -z "$(git status --porcelain --untracked-files=all)" ]] || fail SOURCE_DIRTY 3
passed source-clean
/usr/bin/python3 -I "$here/git_modes.py" . || fail GIT_MODES_GATE_FAILED 6
passed git-modes

sed -e "s/__PKT_COMMIT__/$revision/" -e "s/__PKT_NODE_ARCH__/$arch/" "$here/../packet-template/acceptance/helpers/collect-installer-dependencies.mjs" > "$out/collect-installer-dependencies.mjs"
! grep -q "__PKT_" "$out/collect-installer-dependencies.mjs" || fail HELPER_PLACEHOLDER_LEFT 2
set -m
(
  trap 'exit 143' TERM
  node "$out/collect-installer-dependencies.mjs" --source-root "$source" --modules-root "$source/node_modules" --output "$out/installer-dependencies" --npm-cli "$tools/npm/package/bin/npm-cli.js" > "$out/collect.log" 2>&1
) &
collecting=$!
bash "$here/computer-images.sh" "$out/materials/computer-images.json" > "$out/images.log" 2>&1 &
images=$!
set +m

TMPDIR="$scratch" HIMAWARI_TEST_TEMP_ROOT="$scratch" node scripts/ci/local.mjs --check build --tools "$tools" --output "$report" > "$out/build.log" 2>&1
code=$?
[[ "$code" == 0 ]] || tail -n 60 "$out/build.log"
/usr/bin/python3 -I "$here/build-verdict.py" "$report/local-summary.json" "$revision" build || fail "BUILD_NOT_PASSED exit=$code" 8
built="$report/build-linux-$arch"
mapfile -t artifacts < <(ls "$built"/linux-"$arch"-abi[0-9]*-"$revision"-*-1.tar.gz 2> /dev/null)
[[ "${#artifacts[@]}" -eq 1 ]] || fail "ARTIFACT_COUNT ${#artifacts[@]}" 8
passed build
artifact="$out/materials/$(basename "${artifacts[0]}")"
cp "${artifacts[0]}" "$artifact"
cp "$built/context.json" "$out/materials/context.json"
digest="$(/usr/bin/python3 -I - "$built/build/build.json" "$artifact" "$out/materials/context.json" "$revision" <<'PY'
import hashlib, json, os, sys
build = json.load(open(sys.argv[1]))
artifact, context, revision = sys.argv[2:5]
problems = [name for name, held in {
    'status': build["status"] == "passed",
    'archiveSha256': build["archiveSha256"] == hashlib.sha256(open(artifact, "rb").read()).hexdigest(),
    'archiveBytes': build["archiveBytes"] == os.path.getsize(artifact),
    'builtCommit': build["manifest"]["context"]["testedSha"] == revision,
    'contextCommit': json.load(open(context))["testedSha"] == revision,
}.items() if not held]
if problems:
    sys.exit(' '.join(problems))
print(build["manifest"]["sourceTreeSha256"])
PY
)" || fail BUILD_RECORD_MISMATCH 8
passed build-record

capture="$out/capture/sixth-source-inputs-01"
mkdir -p "$out/capture"
mkdir -m 700 "$capture"
module_sha() { git show "$revision:$1" | sha256sum | cut -d' ' -f1; }
verify_artifact_sha=$(module_sha scripts/ci/verify-artifact.mjs)
source_inputs_sha=$(module_sha scripts/ci/source-inputs.mjs)
[[ "$verify_artifact_sha" =~ ^[0-9a-f]{64}$ && "$source_inputs_sha" =~ ^[0-9a-f]{64}$ ]] || fail MODULE_HASH_UNAVAILABLE 2
sed -e "s/__EXPECTED_DIGEST__/$digest/" -e "s/__REVISION__/$revision/" -e "s|__BUILDER_SOURCE__|$source|g" -e "s|__BUILDER_EVIDENCE_ROOT__|$out/capture|g" -e "s|__BUILDER_HOME__|$HOME|g" -e "s/__BUILDER_UID__/$(id -u)/g" -e "s/__BUILDER_ARCH__/$arch/g" -e "s/__BUILDER_HOSTNAME__/$(hostname)/g" -e "s/__BUILDER_VERIFY_ARTIFACT_SHA256__/$verify_artifact_sha/g" -e "s/__BUILDER_SOURCE_INPUTS_SHA256__/$source_inputs_sha/g" "$here/capture-build-source-inputs.template.mjs" > "$capture/capture-build-source-inputs.mjs"
! grep -q "__REVISION__\|__EXPECTED_DIGEST__\|__BUILDER_\|__PKT_" "$capture/capture-build-source-inputs.mjs" || fail HELPER_PLACEHOLDER_LEFT 2
(cd / && node "$capture/capture-build-source-inputs.mjs" > "$capture/capture.stdout" 2> "$capture/capture.stderr") || {
  /usr/bin/python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("error"))' "$capture/capture.stdout" || tail -n 20 "$capture/capture.stderr"
  fail CAPTURE_FAILED 3
}
cp "$capture/source-build-inputs.json" "$out/materials/source-build-inputs.json"
passed source-inputs

wait "$collecting" || { tail -n 40 "$out/collect.log"; fail COLLECT_FAILED 4; }
collecting=
for name in node-modules.tar.gz node-modules.json npm-ls.json; do
  cp "$out/installer-dependencies/$name" "$out/materials/$name" || fail "COLLECTED_FILE_MISSING $name" 4
done
passed installed-dependencies

read -r python_version python_file python_sha < <(/usr/bin/python3 -I -c 'import json, sys; python = json.load(open(sys.argv[1]))["python"]; artifact = python["artifacts"]["linux-" + sys.argv[2]]; print(python["version"], artifact["filename"], artifact["sha256"])' ci/toolchain-lock.json "$arch")
cp "$tools/downloads/$python_file" "$out/materials/python-$python_version.tar.gz" || fail "PYTHON_MATERIAL_MISSING $python_file" 4
[[ "$(sha256sum "$out/materials/python-$python_version.tar.gz" | cut -d' ' -f1)" == "$python_sha" ]] || fail PYTHON_MATERIAL_DIGEST 4
passed python-material

wait "$images" || { cat "$out/images.log"; fail COMPUTER_IMAGES_FAILED 4; }
images=
grep "^COMPUTER_IMAGE " "$out/images.log"
passed computer-images

git bundle create -q "$out/materials/source.bundle" HEAD "^$base" || fail SOURCE_BUNDLE_FAILED 4
/usr/bin/python3 -I "$here/package.py" pack "$out/materials" "$package" --commit "$revision" --tree "$tree" --base "$base" --arch "$arch" "${checks[@]}" || fail PACK_FAILED 4
echo "PACKAGE_BUILD_OK $package $((SECONDS))s"
