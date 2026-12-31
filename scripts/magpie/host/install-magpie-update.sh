#!/bin/bash
set -euo pipefail
usage() {
  echo "usage: bash $0 install --instance instance.json --lock deploy.lock | remove" >&2
  exit 64
}
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
prefix="${MAGPIE_UPDATE_ROOT:-}"
systemctl_command="${MAGPIE_UPDATE_SYSTEMCTL:-systemctl}"
units="$prefix/etc/systemd/system"
library="$prefix/usr/local/lib/magpie-update"
command_path="$prefix/usr/local/sbin/magpie-update"

if [[ -z "$prefix" && "$(id -u)" != 0 ]]; then
  echo "MAGPIE_UPDATE_NEEDS_ROOT" >&2
  exit 77
fi
case "$mode" in
  remove)
    "$systemctl_command" disable --now magpie-update.timer magpie-update-push.path 2> /dev/null || true
    rm -f "${units:?}/magpie-update.service" "${units:?}/magpie-update.timer" "${units:?}/magpie-update-push.service" "${units:?}/magpie-update-push.path"
    rm -f "${command_path:?}" "${library:?}/magpie-update.mjs" "${library:?}/push.py"
    "$systemctl_command" daemon-reload
    echo "MAGPIE_UPDATE_REMOVED"
    exit 0
    ;;
  install) ;;
  *) usage ;;
esac
instance=""
lock=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --instance) [[ "$#" -ge 2 ]] || usage; instance="$2"; shift 2 ;;
    --lock) [[ "$#" -ge 2 ]] || usage; lock="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[[ -n "$instance" && "$lock" =~ ^/[A-Za-z0-9._/-]+$ ]] || usage
values="$(/usr/bin/python3 -I - "$instance" <<'PY'
import json, re, sys
try:
    fixed = json.load(open(sys.argv[1]))["fixedByTemplate"]
    values = [fixed[key] for key in ("serviceAccount", "unitPath", "releasesRoot", "config", "stateRoot")]
except (OSError, ValueError, KeyError, TypeError):
    sys.exit("MAGPIE_UPDATE_INSTANCE_INVALID")
if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", values[0]) or not all(isinstance(value, str) and re.fullmatch(r"/[A-Za-z0-9._/-]+", value) for value in values[1:]):
    sys.exit("MAGPIE_UPDATE_INSTANCE_INVALID")
print(" ".join(values))
PY
)" || exit 2
read -r account unit_path releases config state_root <<< "$values"

umask 022
mkdir -p "$units" "$library" "$(dirname "$command_path")"
install -m 0644 "$here/magpie-update.mjs" "$library/magpie-update.mjs"
install -m 0755 "$here/../../operations/heartbeat/himawari-outage-push.py" "$library/push.py"
cat > "$command_path" <<COMMAND
#!/bin/bash
set -uo pipefail
export HIMAWARI_OPS_CONFIG=$config HIMAWARI_OPS_STATE_ROOT=$(dirname "$state_root") HIMAWARI_OPS_DATABASE=$state_root/data/product.sqlite
run() { /opt/himawari/node/bin/node --no-warnings /usr/local/lib/magpie-update/magpie-update.mjs "\${1:-}"; }
[[ -n "\${1:-}" ]] || { run; exit; }
for ((attempt = 1; ; attempt++)); do
  ( flock -n 9 || exit 75; run "\$1" 9>&- ) 9> $lock
  status=\$?
  (( status == 75 && attempt < 60 )) || exit "\$status"
  sleep 60
done
COMMAND
chmod 0755 "$command_path"
cat > "$units/magpie-update.service" <<UNIT
[Unit]
Description=Take the newest stable Magpie, and put the earlier one back if it does not answer
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/magpie-update auto
StateDirectory=magpie-update
StateDirectoryMode=0755
TimeoutStartSec=90min
SyslogIdentifier=magpie-update
UNIT
cat > "$units/magpie-update.timer" <<UNIT
[Unit]
Description=Look for a newer stable Magpie once a week

[Timer]
OnCalendar=Wed *-*-* 05:05:00 Asia/Tokyo
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > "$units/magpie-update-push.service" <<UNIT
[Unit]
Description=Tell the owner's iPhone that a Magpie version was refused
StartLimitIntervalSec=1h
StartLimitBurst=5

[Service]
Type=oneshot
User=$account
ExecStart=/usr/bin/python3 -I /usr/local/lib/magpie-update/push.py --kind magpie --unit-path $unit_path --releases-root $releases --config $config --secret-dir $state_root/secrets --event-file /var/lib/magpie-update/alert.json
Restart=on-failure
RestartSec=60
TimeoutStartSec=120
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectHome=read-only
SyslogIdentifier=magpie-update-push
UNIT
cat > "$units/magpie-update-push.path" <<UNIT
[Unit]
Description=Watch the Magpie update for an alert

[Path]
PathChanged=/var/lib/magpie-update/alert.json
Unit=magpie-update-push.service

[Install]
WantedBy=paths.target
UNIT
"$systemctl_command" daemon-reload
"$systemctl_command" enable --now magpie-update.timer magpie-update-push.path
"$systemctl_command" restart magpie-update.timer
echo "MAGPIE_UPDATE_INSTALLED"
