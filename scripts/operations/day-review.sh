#!/bin/bash
set -uo pipefail
umask 077

node_bin="${HIMAWARI_OPS_NODE:-/opt/himawari/node/bin/node}"
config="${HIMAWARI_OPS_CONFIG:-/etc/himawari/config.json}"
config="$(readlink -e "$config" || printf '%s' "$config")"
unit_path="${HIMAWARI_OPS_UNIT_PATH:-/etc/systemd/system/himawari-prod.service}"
install_root="${HIMAWARI_OPS_INSTALL_ROOT:-/opt/himawari}"
state_root="${HIMAWARI_OPS_STATE_ROOT:-/var/lib/himawari}"
service_account="${HIMAWARI_OPS_SERVICE_ACCOUNT:-himawari-prod}"
runuser_bin="${HIMAWARI_OPS_RUNUSER:-runuser}"
here="$(cd "$(dirname "$0")" && pwd)"
seal_key="$here/eval-export.pub.pem"
since="$1"

refuse() {
  echo "OPS_REFUSED $1: $2" >&2
  exit 70
}

serving_release() {
  if [[ -L "$install_root/current" ]]; then
    readlink -e "$install_root/current"
  else
    grep -oE "$(printf '%s' "$install_root/releases" | sed 's/[][\\.*^$/]/\\&/g')/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}" "$unit_path" 2> /dev/null | head -1
  fi
}

as_himawari() {
  "$runuser_bin" -u "$service_account" -- "$@"
}

exam_key=""
IFS= read -r -t 5 exam_key || true
[[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin"
[[ -s "$seal_key" ]] || refuse DAY_REVIEW_KEY_MISSING "$seal_key"
serving="$(serving_release)"
[[ -n "$serving" && -x "$serving/bin/himawari" ]] || refuse DAY_REVIEW_RELEASE_UNKNOWN "$unit_path names no release with bin/himawari under $install_root/releases"
serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
[[ -n "$serving_path" ]] || refuse DAY_REVIEW_ENVIRONMENT_UNKNOWN "$unit_path sets no PATH"
pi="$(find "$serving" -maxdepth 8 -path '*/node_modules/@earendil-works/pi-ai' 2> /dev/null | head -1)"
[[ -n "$pi" && -r "$pi/dist/providers/all.js" ]] || refuse DAY_REVIEW_PI_MISSING "the serving release ${serving##*/} carries no pi-ai to ask a model with"

work="$(mktemp -d)"
staging="$(as_himawari mktemp -d)" || refuse DAY_REVIEW_STAGING_FAILED "the service account could not make a temporary directory"
trap 'rm -rf "$work"; as_himawari rm -rf "$staging"' EXIT
mkdir "$work/code" && cp -r "$here/day-review.mjs" "$here/browser-walk" "$work/code/" && chmod 0755 "$work" && chmod -R a+rX "$work/code"

start="$(date -u -d "$since" +%s)"
traces=()
for window in 0 1 2 3 4 5 6 7; do
  from="$(date -u -d "@$((start + window * 10800))" +%Y-%m-%dT%H:%M:%SZ)"
  outcome="$(as_himawari env -i "PATH=$serving_path" "$serving/bin/himawari" data export-run-trace --live --since "$from" --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/$window" --operator day-review 2>&1)" \
    || refuse DAY_REVIEW_EXPORT_FAILED "window=$window code=$(printf '%s' "$outcome" | grep -oE '"code":"[A-Z][A-Z0-9_]{0,63}"' | tail -1 | cut -d'"' -f4)"
  traces+=("$staging/$window/run-trace.json")
done

echo "OPS_DAY_REVIEW since $(date -u -d "@$start" +%Y-%m-%dT%H:%M:%SZ)"
printf '%s\n' "$exam_key" | as_himawari env -i "$node_bin" --no-warnings "$work/code/day-review.mjs" "$config" "$state_root/state/data/product.sqlite" "$pi" "$staging/found.json" "${traces[@]}" 2> "$work/error"
status=$?
if [[ "$status" -ne 0 ]]; then
  refuse DAY_REVIEW_BROKE "status=$status $(grep -oE '^[A-Za-z]*Error( \[[A-Z_]+\])?' "$work/error" | head -1)"
fi
as_himawari test -s "$staging/found.json" || exit 0
as_himawari cat "$staging/found.json" | gzip -c > "$work/plain"
head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$work/key"
openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$work/key" -in "$work/plain" -out "$work/body" \
  && openssl pkeyutl -encrypt -pubin -inkey "$seal_key" -pkeyopt rsa_padding_mode:oaep -in "$work/key" -out "$work/key.sealed" \
  || refuse DAY_REVIEW_SEAL_FAILED "openssl could not seal what was found"
echo "OPS_SEALED_KEY $(base64 -w0 "$work/key.sealed")"
echo "OPS_SEALED_BEGIN"
gzip -c "$work/body" | base64 -w 76
echo "OPS_SEALED_END bytes=$(wc -c < "$work/plain")"
