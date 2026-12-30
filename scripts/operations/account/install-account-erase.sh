#!/bin/bash
set -euo pipefail
usage() {
  cat >&2 <<'TEXT'
usage: bash install-account-erase.sh install [--instance <instance.json>]
       bash install-account-erase.sh status
TEXT
  exit 64
}
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
prefix="${ACCOUNT_ERASE_ROOT:-}"
systemctl_command="${ACCOUNT_ERASE_SYSTEMCTL:-systemctl}"
instance="$repo/scripts/delivery-mode/instances/andy-production.json"
script_path="$prefix/usr/local/sbin/himawari-account-erase"
settings_path="$prefix/etc/himawari-account-erase/settings.json"
unit_directory="$prefix/etc/systemd/system"
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --instance) [[ "$#" -ge 2 ]] || usage; instance="$2"; shift 2 ;;
    *) usage ;;
  esac
done
if [[ -z "$prefix" && "$(id -u)" != 0 ]]; then
  echo "ACCOUNT_ERASE_INSTALL_REFUSED NEEDS_ROOT: run as root" >&2
  exit 77
fi

case "$mode" in
  status)
    "$systemctl_command" is-active himawari-account-erase.timer himawari-account-erase.path || true
    /usr/bin/python3 -I "$script_path" --settings "$settings_path" status
    exit 0
    ;;
  install) ;;
  *) usage ;;
esac

umask 022
mkdir -p "$(dirname "$script_path")" "$unit_directory"
install -d -m 0700 "$(dirname "$settings_path")"
install -m 0755 "$here/himawari-account-erase.py" "$script_path"
/usr/bin/python3 -I - "$here/settings.json" "$instance" "$repo/scripts/operations/computers/settings.json" "$settings_path" <<'PY'
import json, os, sys
settings, instance, computers = (json.load(open(path, encoding="utf-8")) for path in sys.argv[1:4])
target = sys.argv[4]
fixed = instance["fixedByTemplate"]
for name in ("serviceAccount", "unit", "unitPath", "config", "stateRoot", "releasesRoot"):
    settings[name] = fixed[name]
settings["computers"].update({"stateDirectory": computers["paths"]["stateDirectory"], "docker": computers["paths"]["docker"]})
staged = target + ".new"
with open(staged, "w", encoding="utf-8") as handle:
    json.dump(settings, handle, ensure_ascii=False, indent=2, sort_keys=True)
    handle.write("\n")
os.chmod(staged, 0o600)
os.replace(staged, target)
PY
read -r state_root schedule < <(/usr/bin/python3 -I -c 'import json, sys; settings = json.load(open(sys.argv[1], encoding="utf-8")); print(settings["stateRoot"], settings["schedule"])' "$settings_path")
cat > "$unit_directory/himawari-account-erase.service" <<UNIT
[Unit]
Description=Erase everything once a deleted account's seven days are over
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-account-erase check
TimeoutStartSec=3h
SyslogIdentifier=himawari-account-erase
UNIT
cat > "$unit_directory/himawari-account-erase.timer" <<UNIT
[Unit]
Description=Look every few minutes whether a deleted account is due

[Timer]
OnCalendar=$schedule
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > "$unit_directory/himawari-account-erase.path" <<UNIT
[Unit]
Description=Notice right away when the owner asks to delete the account

[Path]
PathChanged=$state_root/account-deletion.json

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$unit_directory"/himawari-account-erase.{service,timer,path}
"$systemctl_command" daemon-reload
"$systemctl_command" enable --now himawari-account-erase.timer himawari-account-erase.path
echo "ACCOUNT_ERASE_INSTALLED"
