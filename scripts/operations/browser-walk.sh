#!/bin/bash
set -uo pipefail
umask 077

node_bin="${HIMAWARI_OPS_NODE:-/opt/himawari/node/bin/node}"
config="${HIMAWARI_OPS_CONFIG:-/etc/himawari/config.json}"
computers_socket="${HIMAWARI_OPS_COMPUTERS_SOCKET:-/run/himawari-computers/computers.sock}"
unit="${HIMAWARI_OPS_UNIT:-himawari-prod.service}"
unit_path="${HIMAWARI_OPS_UNIT_PATH:-/etc/systemd/system/himawari-prod.service}"
install_root="${HIMAWARI_OPS_INSTALL_ROOT:-/opt/himawari}"
state_root="${HIMAWARI_OPS_STATE_ROOT:-/var/lib/himawari}"
service_account="${HIMAWARI_OPS_SERVICE_ACCOUNT:-himawari-prod}"
runuser_bin="${HIMAWARI_OPS_RUNUSER:-runuser}"
systemd_run_bin="${HIMAWARI_OPS_SYSTEMD_RUN:-/usr/bin/systemd-run}"
room="${HIMAWARI_OPS_WALK_ROOM:-/run/himawari-browser-walk}"
journalctl_bin="${HIMAWARI_OPS_JOURNALCTL:-journalctl}"
kept="${HIMAWARI_OPS_WALK_KEPT:-/var/lib/himawari-deploy/browser-walk}"
here="$(cd "$(dirname "$0")" && pwd)"
seal_key="$here/eval-export.pub.pem"

refuse() {
  echo "OPS_REFUSED $1: $2" >&2
  exit 70
}

same_questions=0
own_use=0
ask=0
for option in "$@"; do
  case "$option" in
    --same-questions) same_questions=1 ;;
    --own-use) own_use=1 ;;
    --ask) ask=1 ;;
    *) refuse BROWSER_WALK_OPTION_UNKNOWN "$option" ;;
  esac
done

[[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin"
[[ -S "$computers_socket" ]] || refuse COMPUTERS_SOCKET_MISSING "$computers_socket"
[[ -s "$seal_key" ]] || refuse BROWSER_WALK_KEY_MISSING "$seal_key"
mkdir -p "$kept" || refuse BROWSER_WALK_KEPT_UNWRITABLE "$kept"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
"$node_bin" "$here/browser-walk/limits.mjs" "$config" > "$work/limits.json" 2> "$work/error" \
  || refuse BROWSER_WALK_CONFIG_INVALID "$(tail -1 "$work/error" | cut -c1-300)"

serving=""
read_what_he_used() {
  local pattern serving_path days since staging outcome status
  pattern="$(printf '%s' "$install_root/releases" | sed 's/[][\\.*^$/]/\\&/g')/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}"
  serving="$(grep -oE "$pattern" "$unit_path" 2> /dev/null | head -1)"
  [[ -n "$serving" && -x "$serving/bin/himawari" ]] || refuse BROWSER_WALK_RELEASE_UNKNOWN "$unit_path names no release with bin/himawari under $install_root/releases"
  serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
  [[ -n "$serving_path" ]] || refuse BROWSER_WALK_ENVIRONMENT_UNKNOWN "$unit_path sets no PATH"
  days="$("$node_bin" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).usedWithinDays' "$here/browser-walk/settings.json")"
  since="$(date -u -d "$days days ago" +%Y-%m-%dT%H:%M:%SZ)"
  staging="$("$runuser_bin" -u "$service_account" -- mktemp -d)" || refuse BROWSER_WALK_STAGING_FAILED "the service account could not make a temporary directory"
  outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data export-browser-use --live --since "$since" --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/use" --operator browser-walk 2>&1)"
  status=$?
  [[ "$status" -ne 0 ]] || "$runuser_bin" -u "$service_account" -- cat "$staging/use/browser-use.json" > "$work/use.json" || status=1
  "$runuser_bin" -u "$service_account" -- rm -rf "$staging"
  [[ "$status" -eq 0 ]] || refuse BROWSER_WALK_EXPORT_FAILED "code=$(printf '%s' "$outcome" | grep -oE '"code":"[A-Z][A-Z0-9_]{0,63}"' | tail -1 | cut -d'"' -f4)"
  echo "OPS_WALK_USED $(printf '%s' "$outcome" | tail -1 | grep -oE '"counts":\{[^}]*\}')"
}

say_it_to_a_second_himawari() {
  local status
  mkdir -p "$work/code/scripts/operations" "$work/code/packages/testing/src" "$work/models"
  cp -r "$here/browser-walk" "$work/code/scripts/operations/" \
    && cp "$here/../../packages/testing/src/device-test-client.ts" "$here/../../packages/testing/src/passkey-authenticator.ts" "$work/code/packages/testing/src/" \
    || refuse BROWSER_WALK_ASK_MISSING "the device client is not next to the walk"
  [[ ! -d "$state_root/state/models" ]] || cp -r "$state_root/state/models/." "$work/models/"
  chmod -R a+rX "$work/code" "$work/models"
  "$node_bin" -e '
const { readFileSync } = require("node:fs");
const [config, secrets, use, limits, prefix, socketPath, room] = process.argv.slice(1);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const live = read(config);
const primary = live.modelDescriptors.find(({ role }) => role === "primary");
const { ref, version } = live.secretReferences.find((entry) => entry.ref === primary.secretRef);
const key = readFileSync(`${secrets}/${ref}.${version}`, "utf8").trim();
process.stdout.write(JSON.stringify({ live, key, use: read(use), limits: read(limits), prefix, socketPath, modelsDirectory: `${room}/models` }));
' "$config" "$state_root/state/secrets" "$work/use.json" "$work/limits.json" "$serving" "$computers_socket" "$room" 2> /dev/null \
    | "$systemd_run_bin" --quiet --wait --collect --pipe --unit "himawari-browser-ask-$$" \
      -p DynamicUser=yes -p "SupplementaryGroups=$(stat -c %g "$computers_socket")" \
      -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes -p NoNewPrivileges=yes \
      -p "InaccessiblePaths=-$state_root -/etc/himawari -/run/himawari" \
      -p "BindReadOnlyPaths=$work/code:$room/code" -p "BindReadOnlyPaths=$work/models:$room/models" \
      -p IPAddressDeny=any -p IPAddressAllow=localhost \
      -p MemoryMax=2G -p MemorySwapMax=0 -p TasksMax=512 -p OOMScoreAdjust=1000 -p Nice=19 -p CPUWeight=20 -p RuntimeMaxSec=1800 \
      -- "$node_bin" --no-warnings "$room/code/scripts/operations/browser-walk/ask.mjs" > "$work/asked" 2> "$work/ask-error"
  status=$?
  grep -E '^OPS_ASK(_RESULT|_NOT_TODAY|_NO_QUESTIONS)? ' "$work/asked"
  sed -n 's/^OPS_ASK_DETAILS //p' "$work/asked" > "$work/ask-details.json"
  if ! grep -qE '^OPS_ASK_(RESULT|NOT_TODAY|NO_QUESTIONS) ' "$work/asked"; then
    echo "OPS_ASK_RESULT {\"broke\":true,\"status\":$status}"
    "$node_bin" -p 'JSON.stringify({ broke: require("node:fs").readFileSync(process.argv[1], "utf8").slice(-4000) })' "$work/ask-error" > "$work/ask-details.json"
    return 1
  fi
  [[ "$status" == 0 || "$status" == 69 || "$status" == 70 ]]
}

seal() {
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$work/key"
  "$node_bin" -e '
const { existsSync, readFileSync, statSync } = require("node:fs");
const read = (file) => (existsSync(file) && statSync(file).size > 0 ? JSON.parse(readFileSync(file, "utf8")) : null);
const [walk, ask] = process.argv.slice(1).map(read);
process.stdout.write(JSON.stringify({ ...walk, ask }));
' "$work/details.json" "$work/ask-details.json" | gzip -c > "$work/plain" \
    && openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$work/key" -in "$work/plain" -out "$work/body" \
    && openssl pkeyutl -encrypt -pubin -inkey "$seal_key" -pkeyopt rsa_padding_mode:oaep -in "$work/key" -out "$work/key.sealed" \
    || refuse BROWSER_WALK_SEAL_FAILED "openssl could not seal the details"
  echo "OPS_SEALED_KEY $(base64 -w0 "$work/key.sealed")"
  echo "OPS_SEALED_BEGIN"
  gzip -c "$work/body" | base64 -w 76
  echo "OPS_SEALED_END bytes=$(wc -c < "$work/plain")"
}

own_trouble() {
  local since now
  since="$(cat "$kept/own-use-through" 2> /dev/null)"
  [[ "$since" =~ ^[0-9]+$ ]] || since="$(date -d '1 day ago' +%s)"
  now="$(date +%s)"
  "$journalctl_bin" -u "$unit" --since "@$since" --until "@$now" --no-pager -q -o cat 2> /dev/null \
    | grep -F '"event":"browser.trouble"' | grep -oE '"kind":"[a-z]+"' | cut -d'"' -f4 | sort | uniq -c > "$work/trouble"
  echo "OPS_OWN_USE since=$(date -u -d "@$since" +%Y-%m-%dT%H:%M:%SZ) $(awk '{print $2 "=" $1}' "$work/trouble" | tr '\n' ' ')"
  echo "$now" > "$kept/own-use-through"
  [[ ! -s "$work/trouble" ]]
}

questions=()
if [[ "$same_questions" == 0 ]]; then
  read_what_he_used
  questions=("$work/use.json")
fi
"$node_bin" "$here/browser-walk.mjs" "$work/limits.json" "$computers_socket" "$kept/last.json" "$work/details.json" ${questions[@]+"${questions[@]}"}
status=$?
if [[ "$ask" == 1 && -s "$work/use.json" ]] && ! say_it_to_a_second_himawari && [[ "$status" == 0 ]]; then status=1; fi
[[ ! -s "$work/details.json" ]] || seal
if [[ "$own_use" == 1 ]] && ! own_trouble && [[ "$status" == 0 ]]; then status=1; fi
exit "$status"
