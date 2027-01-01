#!/bin/bash
set -euo pipefail
usage() {
  echo "usage: bash $0 install --instance instance.json < github-token-file | status | remove [--purge]" >&2
  exit 64
}
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
prefix="${TESTFLIGHT_DAILY_ROOT:-}"
systemctl_command="${TESTFLIGHT_DAILY_SYSTEMCTL:-systemctl}"
script_path="$prefix/usr/local/sbin/himawari-testflight-daily"
token_path="$prefix/etc/himawari-testflight-daily/github-token"
unit_directory="$prefix/etc/systemd/system"
state_directory="/var/lib/himawari-testflight-daily"
timers=(trigger verify follow-up nightly audit)
push_script_path="$prefix/usr/local/sbin/himawari-testflight-push"
push_service_path="$unit_directory/himawari-testflight-push.service"
push_path_path="$unit_directory/himawari-testflight-push.path"

if [[ -z "$prefix" && "$(id -u)" != 0 ]]; then
  echo "TESTFLIGHT_DAILY_NEEDS_ROOT" >&2
  exit 77
fi

case "$mode" in
  status)
    "$systemctl_command" list-timers 'himawari-testflight-daily-*.timer' --no-pager || true
    "$systemctl_command" is-active himawari-testflight-push.path || true
    for name in "${timers[@]}"; do
      journalctl -u "himawari-testflight-daily-$name.service" -n 3 --no-pager -o cat 2>/dev/null || true
    done
    exit 0
    ;;
  remove)
    purge=0
    [[ "${1:-}" == --purge ]] && purge=1
    for name in "${timers[@]}"; do
      "$systemctl_command" disable --now "himawari-testflight-daily-$name.timer" 2>/dev/null || true
      rm -f "$unit_directory/himawari-testflight-daily-$name.timer" "$unit_directory/himawari-testflight-daily-$name.service"
    done
    "$systemctl_command" disable --now himawari-testflight-push.path 2>/dev/null || true
    rm -f "$push_path_path" "$push_service_path" "$push_script_path" "$script_path"
    [[ "$purge" == 1 ]] && rm -f "$token_path"
    "$systemctl_command" daemon-reload
    echo "TESTFLIGHT_DAILY_REMOVED"
    exit 0
    ;;
  install) ;;
  *) usage ;;
esac

instance=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --instance) [[ "$#" -ge 2 ]] || usage; instance="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[[ -n "$instance" ]] || { echo "TESTFLIGHT_DAILY_INSTANCE_MISSING" >&2; exit 64; }
push_values="$(/usr/bin/python3 -I - "$instance" <<'PY'
import json, re, sys
try:
    fixed = json.load(open(sys.argv[1]))["fixedByTemplate"]
    values = [fixed[key] for key in ("serviceAccount", "unitPath", "releasesRoot", "config", "stateRoot")]
except (OSError, ValueError, KeyError, TypeError):
    sys.exit("TESTFLIGHT_DAILY_INSTANCE_INVALID")
if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", values[0]) or not all(isinstance(value, str) and re.fullmatch(r"/[A-Za-z0-9._/-]+", value) for value in values[1:]):
    sys.exit("TESTFLIGHT_DAILY_INSTANCE_INVALID")
print(" ".join(values))
PY
)" || exit 2
read -r push_account push_unit_path push_releases push_config push_state_root <<< "$push_values"

umask 077
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
head -c 400 > "$staging/token"
[[ -s "$staging/token" ]] || { echo "TESTFLIGHT_DAILY_TOKEN_MISSING" >&2; exit 2; }
/usr/bin/python3 -I "$here/himawari-testflight-daily.py" check-token --token-file "$staging/token" > /dev/null

umask 022
mkdir -p "$(dirname "$script_path")" "$unit_directory" "$(dirname "$token_path")"
chmod 0700 "$(dirname "$token_path")"
install -m 0755 "$here/himawari-testflight-daily.py" "$script_path"
install -m 0600 "$staging/token" "$token_path"
if [[ -z "$prefix" ]]; then chown root:root "$(dirname "$token_path")" "$token_path"; fi

write_units() {
  local name="$1" description="$2" schedule="$3"
  cat > "$unit_directory/himawari-testflight-daily-$name.service" <<UNIT
[Unit]
Description=$description
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-testflight-daily $name --token-file /etc/himawari-testflight-daily/github-token --state-dir $state_directory
StateDirectory=himawari-testflight-daily
StateDirectoryMode=0755
TimeoutStartSec=15min
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6
SyslogIdentifier=himawari-testflight-daily-$name
UNIT
  cat > "$unit_directory/himawari-testflight-daily-$name.timer" <<UNIT
[Unit]
Description=$description schedule

[Timer]
OnCalendar=$schedule
AccuracySec=1s
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  chmod 0644 "$unit_directory/himawari-testflight-daily-$name.service" "$unit_directory/himawari-testflight-daily-$name.timer"
}
write_units trigger "Start the daily TestFlight build" "*-*-* 05:30:00 Asia/Tokyo"
write_units verify "Check that the daily TestFlight build finished and tell the owner if not" "*-*-* 07:50:00 Asia/Tokyo"
write_units follow-up "Change the notice on the owner's iPhone once a late TestFlight build is ready" "*-*-* 08..23:00/10:00 Asia/Tokyo"
write_units nightly "Start the whole iPhone suite and the Mac app build" "*-*-* 00:30:00 Asia/Tokyo"
write_units audit "Start the nightly accessibility audit and scroll test" "*-*-* 02:45:00 Asia/Tokyo"
install -m 0755 "$here/../heartbeat/himawari-outage-push.py" "$push_script_path"
cat > "$push_service_path" <<UNIT
[Unit]
Description=Tell the owner's iPhone when today's TestFlight build did not come out
StartLimitIntervalSec=1h
StartLimitBurst=5

[Service]
Type=oneshot
User=$push_account
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-testflight-push --kind testflight --unit-path $push_unit_path --releases-root $push_releases --config $push_config --secret-dir $push_state_root/secrets --event-file $state_directory/alert.json
Restart=on-failure
RestartSec=60
TimeoutStartSec=120
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectHome=read-only
SyslogIdentifier=himawari-testflight-push
UNIT
cat > "$push_path_path" <<UNIT
[Unit]
Description=Watch the daily TestFlight check for an alert

[Path]
PathChanged=$state_directory/alert.json
Unit=himawari-testflight-push.service

[Install]
WantedBy=paths.target
UNIT
chmod 0644 "$push_service_path" "$push_path_path"
"$systemctl_command" daemon-reload
for name in "${timers[@]}"; do
  "$systemctl_command" enable --now "himawari-testflight-daily-$name.timer"
done
"$systemctl_command" enable --now himawari-testflight-push.path
echo "TESTFLIGHT_DAILY_INSTALLED"
