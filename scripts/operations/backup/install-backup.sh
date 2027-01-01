#!/bin/bash
set -euo pipefail
usage() {
  cat >&2 <<'TEXT'
usage: bash install-backup.sh install --namespace <object storage namespace> --bucket <bucket> [--instance andy-production] [--healthcheck-url-file <file>] [--extra-path <path>]...
       bash install-backup.sh refresh
       bash install-backup.sh sqlite-rsync
       bash install-backup.sh cloudflare < <the key cloudflare-storage.mjs made, on standard input>
       bash install-backup.sh restore-only [--instance andy-production] < <a key that can read both buckets, on standard input>
       bash install-backup.sh status
TEXT
  exit 64
}
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
prefix="${BACKUP_ROOT:-}"
systemctl_command="${BACKUP_SYSTEMCTL:-systemctl}"
metadata_url="${BACKUP_METADATA_URL:-http://169.254.169.254/opc/v2/instance/}"
script_path="$prefix/usr/local/sbin/himawari-backup"
settings_directory="$prefix/etc/himawari-backup"
settings_path="$settings_directory/settings.json"
password_path="$settings_directory/restic-password"
rclone_config="$settings_directory/rclone.conf"
cloudflare_config="$settings_directory/rclone-cloudflare.conf"
work_root="$prefix/var/lib/himawari-backup"
unit_directory="$prefix/etc/systemd/system"
rclone_path="$prefix/usr/local/bin/rclone"
sqlite_rsync_path="$prefix/usr/local/bin/sqlite3_rsync"
litestream_path="$prefix/usr/local/bin/litestream"
follow_script_path="$prefix/usr/local/sbin/himawari-follow"
restore_script_path="$prefix/usr/local/sbin/himawari-restore"
restore_library="$prefix/usr/local/lib/himawari-restore"
pins="$here/pins.json"

refuse() { echo "BACKUP_INSTALL_REFUSED $1: ${2:-}" >&2; exit "${3:-2}"; }
if [[ -z "$prefix" && "$(id -u)" != 0 ]]; then refuse NEEDS_ROOT "run as root" 77; fi
pin() { /usr/bin/python3 -I -c 'import json,sys
value=json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."): value=value[key]
print(value)' "$pins" "$1"; }

ensure_sqlite_rsync() {
  local source_id
  source_id="$(pin sqliteRsync.sourceId)"
  if [[ -x "$sqlite_rsync_path" ]] && [[ "$("$sqlite_rsync_path" --version 2>/dev/null)" == "$source_id" ]]; then
    return 0
  fi
  if [[ -z "$prefix" ]] && ! command -v cc >/dev/null; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends $(pin sqliteRsync.compilerPackages) >/dev/null || refuse COMPILER_INSTALL_FAILED "could not install a C compiler to build sqlite3_rsync"
  fi
  local build url part amalgamation
  build="$(mktemp -d)"
  for part in source amalgamation; do
    url="$(pin "sqliteRsync.$part.url")"
    curl -fsSL --max-time 300 -o "$build/$part.zip" "$url" || { rm -rf "$build"; refuse SQLITE_DOWNLOAD_FAILED "$url"; }
    echo "$(pin "sqliteRsync.$part.sha256")  $build/$part.zip" | sha256sum -c --quiet - || { rm -rf "$build"; refuse SQLITE_DIGEST_MISMATCH "$url"; }
  done
  amalgamation="$(pin sqliteRsync.amalgamation.directory)"
  unzip -q -j "$build/source.zip" "$(pin sqliteRsync.source.member)" -d "$build" &&
    unzip -q "$build/amalgamation.zip" "$amalgamation/sqlite3.c" "$amalgamation/sqlite3.h" -d "$build" &&
    cc -O2 -o "$build/sqlite3_rsync" -DSQLITE_ENABLE_DBPAGE_VTAB -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_OMIT_DEPRECATED -I"$build/$amalgamation" "$build/sqlite3_rsync.c" "$build/$amalgamation/sqlite3.c" ||
    { rm -rf "$build"; refuse SQLITE_RSYNC_BUILD_FAILED "see the compiler output above"; }
  [[ "$("$build/sqlite3_rsync" --version)" == "$source_id" ]] || { rm -rf "$build"; refuse SQLITE_RSYNC_VERSION_MISMATCH "the built program does not report $source_id"; }
  mkdir -p "$(dirname "$sqlite_rsync_path")"
  install -m 0755 "$build/sqlite3_rsync" "$sqlite_rsync_path"
  rm -rf "$build"
  echo "BACKUP_SQLITE_RSYNC_INSTALLED $(pin sqliteRsync.version)"
}

ensure_litestream() {
  [[ -f "$cloudflare_config" ]] || return 0
  local version arch url download
  version="$(pin litestream.version)"
  if [[ -x "$litestream_path" ]] && [[ "$("$litestream_path" version 2>/dev/null)" == *"$version"* ]]; then
    return 0
  fi
  arch="$(dpkg --print-architecture)"
  url="$(pin litestream.url | sed "s/{version}/$version/g; s/{arch}/$arch/g")"
  download="$(mktemp)"
  curl -fsSL --max-time 300 -o "$download" "$url" || { rm -f "$download"; refuse LITESTREAM_DOWNLOAD_FAILED "$url"; }
  echo "$(pin "litestream.sha256.$arch")  $download" | sha256sum -c --quiet - || { rm -f "$download"; refuse LITESTREAM_DIGEST_MISMATCH "$url"; }
  mkdir -p "$(dirname "$litestream_path")"
  install -m 0755 "$download" "$litestream_path"
  rm -f "$download"
  echo "BACKUP_LITESTREAM_INSTALLED $version"
}

sync_policy() {
  /usr/bin/python3 -I -c 'import json, os, sys
settings_path, pins, sources, computers, storage, cloudflare_config, litestream = sys.argv[1:]
with open(settings_path, encoding="utf-8") as handle:
    settings = json.load(handle)
with open(pins, encoding="utf-8") as handle:
    settings["retention"] = json.load(handle)["retention"]
with open(sources, encoding="utf-8") as handle:
    listed = json.load(handle)
settings["sources"] = listed["sources"]
settings["notBackedUp"] = [{key: entry[key] for key in ("path", "reason", "downloadedAgain") if key in entry} for entry in listed["notBackedUp"]]
with open(computers, encoding="utf-8") as handle:
    settings["computersDirectory"] = json.load(handle)["paths"]["stateDirectory"]
with open(storage, encoding="utf-8") as handle:
    cloudflare = json.load(handle)
locked = cloudflare["locked"]
settings["locked"] = {**{key: locked[key] for key in ("bucket", "lockDays", "repositories", "weeklyRepositories", "everyHours", "staleAfterHours")}, "rcloneConfig": cloudflare_config}
settings["follow"] = {**cloudflare["follow"], "rcloneConfig": cloudflare_config, "litestreamPath": litestream}
settings.pop("keepLocal", None)
staged = settings_path + ".new"
with os.fdopen(os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
    json.dump(settings, handle, indent=2, sort_keys=True)
    handle.write("\n")
os.replace(staged, settings_path)' "$settings_path" "$pins" "$here/sources.json" "$here/../computers/settings.json" "$here/cloudflare-storage.json" "${cloudflare_config#$prefix}" "${litestream_path#$prefix}"
}

install_cloudflare_key() {
  /usr/bin/python3 -I -c 'import json, os, re, sys
target = sys.argv[1]
try:
    key = json.loads(sys.stdin.read(4096))
    parts = [key[name] for name in ("accountId", "accessKeyId", "secretAccessKey")]
except (ValueError, KeyError, TypeError):
    sys.exit("BACKUP_INSTALL_REFUSED CLOUDFLARE_KEY_INVALID: standard input is not the key cloudflare-storage.mjs made")
if not all(isinstance(part, str) and re.fullmatch(r"[0-9a-f]{%d}" % size, part) for part, size in zip(parts, (32, 32, 64))):
    sys.exit("BACKUP_INSTALL_REFUSED CLOUDFLARE_KEY_INVALID: the key does not look like a Cloudflare storage key")
account, access, secret = parts
staged = target + ".new"
if os.path.lexists(staged):
    os.unlink(staged)
with os.fdopen(os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as handle:
    handle.write("[himawari-cloudflare]\ntype = s3\nprovider = Cloudflare\naccess_key_id = %s\nsecret_access_key = %s\nendpoint = https://%s.r2.cloudflarestorage.com\nregion = auto\nno_check_bucket = true\n" % (access, secret, account))
    handle.flush()
    os.fsync(handle.fileno())
os.replace(staged, target)' "$cloudflare_config"
}

install_script() (
  umask 022
  mkdir -p "$(dirname "$script_path")"
  install -m 0755 "$here/himawari-backup.py" "$script_path"
  install -m 0755 "$here/himawari-follow.py" "$follow_script_path"
  install -m 0755 "$here/himawari-restore.py" "$restore_script_path"
  rm -rf "$restore_library"
  for part in scripts/operations/backup/start-and-read.mjs packages/testing/src/device-test-client.ts packages/testing/src/passkey-authenticator.ts; do
    install -D -m 0644 "$repo/$part" "$restore_library/$part"
  done
)

write_unit() {
  local name="$1" description="$2" command="$3" schedule="$4" program="${5:-himawari-backup}"
  cat > "$unit_directory/$name.service" <<UNIT
[Unit]
Description=$description
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/$program $command
TimeoutStartSec=3h
Nice=10
IOSchedulingClass=idle
SyslogIdentifier=$name
UNIT
  cat > "$unit_directory/$name.timer" <<UNIT
[Unit]
Description=$description schedule

[Timer]
OnCalendar=$schedule
Persistent=true
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
UNIT
  chmod 0644 "$unit_directory/$name.service" "$unit_directory/$name.timer"
}
write_deletion_list_unit() {
  local state_root
  state_root="$(/usr/bin/python3 -I -c 'import json, sys
print(json.load(open(sys.argv[1], encoding="utf-8"))["stateRoot"])' "$settings_path")"
  cat > "$unit_directory/himawari-backup-deletions.service" <<UNIT
[Unit]
Description=Keep the newest list of deleted chats off this machine
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-backup deletions --wait-seconds 2700
TimeoutStartSec=1h
Nice=10
IOSchedulingClass=idle
SyslogIdentifier=himawari-backup-deletions
UNIT
  cat > "$unit_directory/himawari-backup-deletions.path" <<UNIT
[Unit]
Description=Watch the list of deleted chats

[Path]
PathChanged=$state_root/data/chat-deletions.json

[Install]
WantedBy=multi-user.target
UNIT
  chmod 0644 "$unit_directory/himawari-backup-deletions.service" "$unit_directory/himawari-backup-deletions.path"
}
write_follow_units() {
  cat > "$unit_directory/himawari-follow.service" <<UNIT
[Unit]
Description=Keep a copy of the database at Cloudflare a few seconds behind
After=network-online.target himawari-backup.timer
Wants=network-online.target
PartOf=himawari-backup.timer
ConditionPathExists=${cloudflare_config#$prefix}
ConditionPathExists=!${work_root#$prefix}/account-erasing
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-follow run
Restart=always
RestartSec=5
KillMode=mixed
TimeoutStopSec=60
Nice=5
SyslogIdentifier=himawari-follow

[Install]
WantedBy=himawari-backup.timer
UNIT
  cat > "$unit_directory/himawari-follow-check.service" <<UNIT
[Unit]
Description=Tell the owner's iPhone when the copy at Cloudflare falls behind

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-backup check-follow
SuccessExitStatus=1
SyslogIdentifier=himawari-follow-check
UNIT
  cat > "$unit_directory/himawari-follow-check.timer" <<UNIT
[Unit]
Description=Watch the copy at Cloudflare

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
UNIT
  chmod 0644 "$unit_directory/himawari-follow.service" "$unit_directory/himawari-follow-check.service" "$unit_directory/himawari-follow-check.timer"
}
install_units() {
  local backup_schedule maintain_schedule drill_schedule restore_drill_schedule check_schedule check_hours
  backup_schedule="$(pin schedule.backup)"
  maintain_schedule="$(pin schedule.maintain)"
  drill_schedule="$(pin schedule.drill)"
  restore_drill_schedule="$(pin schedule.restoreDrill)"
  check_schedule="$(pin schedule.check)"
  check_hours="$(pin schedule.checkMaxAgeHours)"
  mkdir -p "$unit_directory"
  local previous_umask
  previous_umask="$(umask)"
  umask 022
  write_unit himawari-backup "Himawari hourly incremental off-site backup" "run --reason hourly" "$backup_schedule"
  write_unit himawari-backup-maintain "Himawari daily backup retention and prune" "maintain" "$maintain_schedule"
  write_unit himawari-backup-drill "Himawari weekly restore drill" "drill" "$drill_schedule"
  write_unit himawari-restore-drill "Start Himawari from the copies at Cloudflare alone, once a week" "drill" "$restore_drill_schedule" himawari-restore
  write_unit himawari-backup-check "Tell the owner's iPhone when no backup has succeeded for $check_hours hours" "check --max-age-hours $check_hours" "$check_schedule"
  write_deletion_list_unit
  write_follow_units
  umask "$previous_umask"
  "$systemctl_command" daemon-reload
  "$systemctl_command" enable --now himawari-backup.timer himawari-backup-maintain.timer himawari-backup-drill.timer himawari-restore-drill.timer himawari-backup-check.timer himawari-backup-deletions.path himawari-follow-check.timer himawari-follow.service
}

find_instance() {
  instance_file="$repo/scripts/delivery-mode/instances/$instance.json"
  [[ -f "$instance_file" ]] || refuse INSTANCE_UNKNOWN "$instance_file"
}
ensure_restic() {
  if [[ -z "$prefix" ]]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$(pin restic.aptPackage)" unzip >/dev/null
  fi
  restic_version="$(/usr/bin/restic version 2>/dev/null | awk '{print $2}')" || true
  /usr/bin/python3 -I -c 'import sys
have=[int(x) for x in sys.argv[1].split(".")[:3]]; need=[int(x) for x in sys.argv[2].split(".")[:3]]
sys.exit(0 if have>=need else 1)' "${restic_version:-0.0.0}" "$(pin restic.minimumVersion)" || refuse RESTIC_TOO_OLD "${restic_version:-missing}"
}
ensure_rclone() {
  local arch
  case "$(uname -m)" in
    aarch64 | arm64) arch=arm64 ;;
    x86_64 | amd64) arch=amd64 ;;
    *) refuse ARCH_UNSUPPORTED "$(uname -m)" ;;
  esac
  rclone_version="$(pin rclone.version)"
  rclone_sha="$(pin "rclone.sha256.$arch")"
  if [[ ! -x "$rclone_path" ]] || ! "$rclone_path" version 2>/dev/null | head -1 | grep -qx "rclone $rclone_version"; then
    download="$(mktemp -d)"
    url="$(pin rclone.url | sed "s/{version}/$rclone_version/g; s/{arch}/$arch/g")"
    curl -fsSL --max-time 300 -o "$download/rclone.zip" "$url" || refuse RCLONE_DOWNLOAD_FAILED "$url"
    echo "$rclone_sha  $download/rclone.zip" | sha256sum -c --quiet - || refuse RCLONE_DIGEST_MISMATCH "$url"
    unzip -q -j "$download/rclone.zip" "rclone-$rclone_version-linux-$arch/rclone" -d "$download"
    mkdir -p "$(dirname "$rclone_path")"
    install -m 0755 "$download/rclone" "$rclone_path"
    rm -rf "$download"
  fi
}
write_settings() {
  /usr/bin/python3 -I - "$instance_file" "$settings_path" "$1" "$password_path" "$2" "${work_root#$prefix}" "$healthcheck_url" "$pins" "$rclone_path" "${extra_paths[@]}" <<'PY'
import json, sys
instance_file, settings_path, repository, password, rclone_config, work_root, healthcheck, pins, rclone_path, *extras = sys.argv[1:]
fixed = json.load(open(instance_file))["fixedByTemplate"]
retention = json.load(open(pins))["retention"]
settings = {
    "repository": repository,
    "serviceAccount": fixed["serviceAccount"],
    "config": fixed["config"],
    "stateRoot": fixed["stateRoot"],
    "unitPath": fixed["unitPath"],
    "releasesRoot": fixed["releasesRoot"],
    "workRoot": work_root,
    "passwordFile": password,
    "rcloneConfig": rclone_config,
    "retention": retention,
    "extraPaths": extras,
}
if healthcheck:
    settings["healthcheckUrl"] = healthcheck
with open(settings_path, "w") as handle:
    json.dump(settings, handle, indent=2, sort_keys=True)
    handle.write("\n")
PY
  chmod 0600 "$settings_path"
}
restore_only() {
  local instance=andy-production healthcheck_url="" extra_paths=()
  if [[ "$#" -gt 0 ]]; then
    [[ "$#" -eq 2 && "$1" == --instance ]] || usage
    instance="$2"
  fi
  find_instance
  [[ -s "$password_path" ]] || refuse PASSWORD_MISSING "write the restic password the owner kept into $password_path first"
  chmod 0600 "$password_path"
  ensure_restic
  ensure_rclone
  install_cloudflare_key
  [[ -f "$settings_path" ]] || write_settings "" ""
  ensure_litestream
  sync_policy
  install_script
  echo "BACKUP_READY_TO_RESTORE run himawari-restore list"
}

case "$mode" in
  status)
    "$systemctl_command" list-timers 'himawari-backup*' --no-pager || true
    [[ -f "$settings_path" ]] && /usr/bin/python3 -I "$script_path" status || echo "BACKUP_NOT_INSTALLED"
    exit 0
    ;;
  refresh)
    [[ -f "$settings_path" ]] || refuse NOT_INSTALLED "run install first"
    ensure_sqlite_rsync
    ensure_litestream
    sync_policy
    install_script
    install_units
    echo "BACKUP_REFRESHED"
    exit 0
    ;;
  cloudflare)
    [[ -f "$settings_path" ]] || refuse NOT_INSTALLED "run install first"
    install_cloudflare_key
    ensure_litestream
    sync_policy
    install_script
    install_units
    "$systemctl_command" restart himawari-follow.service
    echo "BACKUP_CLOUDFLARE_KEY_INSTALLED"
    exit 0
    ;;
  sqlite-rsync)
    ensure_sqlite_rsync
    exit 0
    ;;
  restore-only)
    umask 077
    mkdir -p "$settings_directory" "$work_root"
    restore_only "$@"
    exit 0
    ;;
  install) ;;
  *) usage ;;
esac

namespace=""
bucket=""
instance=andy-production
healthcheck_file=""
extra_paths=()
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --namespace) namespace="${2:-}"; shift 2 ;;
    --bucket) bucket="${2:-}"; shift 2 ;;
    --instance) instance="${2:-}"; shift 2 ;;
    --healthcheck-url-file) healthcheck_file="${2:-}"; shift 2 ;;
    --extra-path) extra_paths+=("${2:-}"); shift 2 ;;
    *) usage ;;
  esac
done
[[ "$namespace" =~ ^[a-z0-9]{1,64}$ ]] || refuse NAMESPACE_INVALID "$namespace"
[[ "$bucket" =~ ^[A-Za-z0-9_.-]{1,256}$ ]] || refuse BUCKET_INVALID "$bucket"
find_instance

metadata="$(curl -fsS --max-time 10 -H 'Authorization: Bearer Oracle' "$metadata_url")" || refuse METADATA_UNREADABLE "$metadata_url"
region="$(printf '%s' "$metadata" | /usr/bin/python3 -I -c 'import json,sys; print(json.load(sys.stdin)["canonicalRegionName"])')"
compartment="$(printf '%s' "$metadata" | /usr/bin/python3 -I -c 'import json,sys; print(json.load(sys.stdin)["compartmentId"])')"
[[ "$region" =~ ^[a-z0-9-]+$ ]] || refuse REGION_INVALID "$region"
[[ "$compartment" =~ ^ocid1\.[a-z]+\.[a-z0-9]+\.[a-z0-9-]*\.[a-z0-9]+$ ]] || refuse COMPARTMENT_INVALID "$compartment"

ensure_restic
ensure_rclone

umask 077
mkdir -p "$settings_directory" "$work_root"
chmod 0700 "$settings_directory" "$work_root"
if [[ ! -s "$password_path" ]]; then
  head -c 48 /dev/urandom | base64 -w0 > "$password_path"
  echo "BACKUP_PASSWORD_CREATED $password_path"
fi
chmod 0600 "$password_path"
cat > "$rclone_config" <<CONF
[himawari-oci]
type = oracleobjectstorage
provider = instance_principal_auth
namespace = $namespace
compartment = $compartment
region = $region
CONF
chmod 0600 "$rclone_config"

healthcheck_url=""
if [[ -n "$healthcheck_file" ]]; then
  healthcheck_url="$(head -c 600 "$healthcheck_file" | tr -d '\n')"
  [[ "$healthcheck_url" =~ ^https://hc-ping\.com/[A-Za-z0-9_-]{1,64}(/[A-Za-z0-9_-]{1,64})?$ ]] || refuse HEALTHCHECK_URL_INVALID "the file must hold one https://hc-ping.com/... URL"
fi

write_settings "rclone:himawari-oci:$bucket/restic" "$rclone_config"
sync_policy
/usr/bin/python3 -I - "$settings_path" "$prefix" <<'PY'
import json, os, pwd, secrets, sys
settings_path, prefix = sys.argv[1:]
settings = json.load(open(settings_path))
config_path = prefix + settings["config"]
secret_dir = prefix + (settings.get("secretDirectory") or os.path.join(settings["stateRoot"], "secrets"))
config = json.load(open(config_path))
references = config.get("secretReferences", [])
if any(entry.get("purpose") == "backup-encryption" for entry in references):
    sys.exit(0)
payload = [entry for entry in references if entry.get("purpose") == "payload-encryption"]
if len(payload) != 1:
    print("BACKUP_INSTALL_REFUSED PAYLOAD_KEY_UNKNOWN: the config must declare exactly one payload-encryption secret", file=sys.stderr)
    sys.exit(2)
names = {entry.get("ref") for entry in references}
ref = "backup-key"
if ref in names:
    print("BACKUP_INSTALL_REFUSED BACKUP_KEY_NAME_TAKEN: " + ref, file=sys.stderr)
    sys.exit(2)
key_path = os.path.join(secret_dir, ref + ".v1")
payload_stat = os.stat(os.path.join(secret_dir, payload[0]["ref"] + "." + payload[0]["version"]))
if not os.path.exists(key_path):
    descriptor = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        handle.write(secrets.token_hex(32))
        handle.flush()
        os.fsync(handle.fileno())
    os.chown(key_path, payload_stat.st_uid, payload_stat.st_gid)
entry = {"ref": ref, "version": "v1", "purpose": "backup-encryption"}
if "scope" in payload[0]:
    entry["scope"] = payload[0]["scope"]
references.append(entry)
config["secretReferences"] = references
config_stat = os.stat(config_path)
staged = config_path + ".backup-key.new"
with open(staged, "w") as handle:
    json.dump(config, handle, indent=2)
    handle.write("\n")
    handle.flush()
    os.fsync(handle.fileno())
os.chmod(staged, config_stat.st_mode & 0o7777)
os.chown(staged, config_stat.st_uid, config_stat.st_gid)
os.replace(staged, config_path)
print("BACKUP_KEY_CREATED " + ref + ".v1 in " + secret_dir.removeprefix(prefix) + " (owner " + pwd.getpwuid(payload_stat.st_uid).pw_name + ")")
PY
ensure_sqlite_rsync
install_script

install_units
echo "BACKUP_INSTALLED repository=rclone:himawari-oci:$bucket/restic region=$region rclone=$rclone_version restic=$restic_version"
