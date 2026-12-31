#!/bin/bash
set -euo pipefail
umask 077
usage() {
  cat >&2 <<'TEXT'
usage: install-phone-line.sh install --secrets <directory> --owner <account>
         standard input: line 1 "user:password@sip-server" (add "/other-user" for practice calls that ring only that user) or "-" to keep the account already here,
         line 2 the public IPv4 address of this machine, then docker save output, gzipped
       install-phone-line.sh status
TEXT
  exit 64
}
here="$(cd "$(dirname "$0")" && pwd)"
settings="$here/phone-line.json"
mode="${1:-}"
[[ "$mode" == install || "$mode" == status ]] || usage
shift
secrets=""
owner=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --secrets) secrets="${2:-}"; shift 2 ;;
    --owner) owner="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done

refuse() { echo "PHONE_LINE_REFUSED $1 ${2:-}" >&2; exit "${3:-2}"; }
setting() { /usr/bin/python3 -I -c 'import json,sys
value=json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."): value=value[key]
print(value)' "$settings" "$1"; }

docker_bin=/usr/bin/docker
container="$(setting host.container)"
service="$(setting host.service)"
config_dir="$(setting host.configDirectory)"
repository="$(setting host.image)"
account_file="$config_dir.account"

in_asterisk() { "$docker_bin" exec "$container" /opt/asterisk/sbin/asterisk -C /etc/asterisk/asterisk.conf -rx "$1" 2>/dev/null; }
calls_now() { in_asterisk "core show channels count" | sed -n 's/^\([0-9][0-9]*\) active calls\{0,1\}.*/\1/p'; }
registration() { in_asterisk "pjsip show registrations" | grep -oE '(Unregistered|Registered|Rejected|Stopped)' | head -1; }

if [[ "$mode" == status ]]; then
  echo "PHONE_LINE_STATUS service=$(systemctl is-active "$service" 2>/dev/null || true) registration=$(registration || true) calls=$(calls_now || true) memory=$("$docker_bin" stats --no-stream --format '{{.MemUsage}}' "$container" 2>/dev/null | tr -d ' ' || true)"
  exit 0
fi

[[ "$(id -u)" == 0 ]] || refuse NEEDS_ROOT "run as root" 77
[[ -d "$secrets" && ! -L "$secrets" ]] || refuse SECRETS_MISSING "$secrets"
id "$owner" >/dev/null 2>&1 || refuse OWNER_MISSING "$owner"
[[ -x "$docker_bin" ]] || refuse DOCKER_MISSING "$docker_bin"
IFS= read -r -t 30 account || refuse INPUT_MISSING "no account line"
IFS= read -r -t 30 public_address || refuse INPUT_MISSING "no public address line"
if [[ "$account" == - ]]; then
  [[ -s "$account_file" ]] || refuse ACCOUNT_MISSING "no line account was installed here yet"
  account="$(cat "$account_file")"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
loaded="$(gunzip -c | "$docker_bin" load)" || refuse IMAGE_NOT_LOADED "the image did not arrive whole"
tag="$(sed -n "s/^Loaded image: \($repository:[A-Za-z0-9._-]*\)$/\1/p" <<<"$loaded")"
[[ -n "$tag" ]] || refuse IMAGE_UNEXPECTED "$loaded"
image="$("$docker_bin" image inspect --format '{{.Id}}' "$tag")"

secret_file="$secrets/$(setting secret.ref).$(setting secret.version)"
if [[ ! -s "$secret_file" ]]; then
  incoming="$(mktemp "$secrets/.phone-line.XXXXXX")"
  openssl rand -hex 32 | tr -d '\n' > "$incoming"
  chown "$owner:$owner" "$incoming"
  mv "$incoming" "$secret_file"
fi
printf '%s\n%s\n' "$account" "$(cat "$secret_file")" | /usr/bin/python3 -I "$here/render.py" "$settings" "$public_address" "$image" "$work" || exit 2

calls="$(calls_now || true)"
[[ -z "$calls" || "$calls" == 0 ]] || refuse CALL_IN_PROGRESS "$calls" 75
unit_file="/etc/systemd/system/$service"
put_in_place() {
  mkdir -p "$(dirname "$config_dir")"
  rm -rf "$config_dir"
  cp -R "$1/config" "$config_dir"
  install -m 0600 "$1/account" "$account_file"
  install -m 0644 "$1/$service" "$unit_file"
  systemctl daemon-reload
  systemctl enable "$service" >/dev/null 2>&1
  systemctl restart "$service"
  state=""
  for _ in $(seq 1 "$(setting host.readySeconds)"); do
    state="$(registration || true)"
    [[ "$state" != Registered ]] || return 0
    sleep 1
  done
  return 1
}
printf '%s\n' "$account" > "$work/account"
before=""
if [[ -d "$config_dir" && -s "$account_file" && -s "$unit_file" ]]; then
  before="$work/before"
  mkdir "$before"
  cp -R "$config_dir" "$before/config"
  cp "$account_file" "$before/account"
  cp "$unit_file" "$before/$service"
fi
if ! put_in_place "$work"; then
  journalctl -u "$service" --no-pager -n 30 >&2 || true
  failed="${state:-the program did not start}"
  [[ -z "$before" ]] || { put_in_place "$before" && failed="$failed; the line that was here before is back" || failed="$failed; the line that was here before did not come back either"; }
  refuse NOT_REGISTERED "$failed" 5
fi
"$docker_bin" image ls --format '{{.Repository}}:{{.Tag}}' "$repository" | grep -v -x -F "$tag" | xargs -r "$docker_bin" image rm >/dev/null 2>&1 || true
echo "PHONE_LINE_READY image=$tag registration=$state"
