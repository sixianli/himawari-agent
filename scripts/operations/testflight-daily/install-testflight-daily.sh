#!/bin/bash
set -euo pipefail
usage() {
  echo "usage: bash $0 install < github-token-file | status | remove [--purge]" >&2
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

if [[ -z "$prefix" && "$(id -u)" != 0 ]]; then
  echo "TESTFLIGHT_DAILY_NEEDS_ROOT" >&2
  exit 77
fi

case "$mode" in
  status)
    "$systemctl_command" list-timers 'himawari-testflight-daily-*.timer' --no-pager || true
    exit 0
    ;;
  remove)
    purge=0
    [[ "${1:-}" == --purge ]] && purge=1
    for name in trigger verify; do
      "$systemctl_command" disable --now "himawari-testflight-daily-$name.timer" 2>/dev/null || true
      rm -f "$unit_directory/himawari-testflight-daily-$name.timer" "$unit_directory/himawari-testflight-daily-$name.service"
    done
    rm -f "$script_path"
    [[ "$purge" == 1 ]] && rm -f "$token_path"
    "$systemctl_command" daemon-reload
    echo "TESTFLIGHT_DAILY_REMOVED"
    exit 0
    ;;
  install) ;;
  *) usage ;;
esac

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
"$systemctl_command" daemon-reload
for name in trigger verify; do
  "$systemctl_command" enable --now "himawari-testflight-daily-$name.timer"
done
echo "TESTFLIGHT_DAILY_INSTALLED"
