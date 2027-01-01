#!/bin/bash
set -uo pipefail
exec 3<&0 < /dev/null
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
instance_name="${HIMAWARI_DEPLOY_INSTANCE:-andy-production}"
host="${HIMAWARI_PACKET_HOST:-}"
commit="${HIMAWARI_DEPLOY_COMMIT:-}"
since="${HIMAWARI_DEPLOY_SINCE:-}"
ssh_bin="${HIMAWARI_PACKET_SSH:-ssh}"
output_root="${HIMAWARI_DEPLOY_OUTPUT_ROOT:-$repo/.ci-output/production}"

refuse() {
  echo "CI_DEPLOY_REFUSED $1: $2" >&2
  exit "${3:-2}"
}

[[ -n "$host" ]] || refuse HOST_MISSING "set HIMAWARI_PACKET_HOST to the production machine address"
[[ "$host" =~ ^[A-Za-z0-9]([A-Za-z0-9.:-]*[A-Za-z0-9])?$ ]] || refuse HOST_UNSAFE "$host"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || refuse COMMIT_INVALID "HIMAWARI_DEPLOY_COMMIT must be a full 40-character commit hash"
[[ -z "$since" || "$since" =~ ^[0-9a-f]{40}$ ]] || refuse SINCE_INVALID "HIMAWARI_DEPLOY_SINCE must be a full 40-character commit hash"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$commit" ]] || refuse CHECKOUT_MISMATCH "the checkout must be exactly $commit"

entry_source="$repo/scripts/install/deploy-entry"
entry_library="${HIMAWARI_DEPLOY_ENTRY_LIBRARY:-/usr/local/lib/himawari-deploy}"
if [[ -d "$entry_source" && -d "$entry_library" ]] && ! diff -r -q "$entry_source" "$entry_library" > /dev/null 2>&1; then
  entry_staging="$(mktemp -d "$entry_library.new.XXXXXX")"
  if cp -R "$entry_source/." "$entry_staging/" && bash -n "$entry_staging/himawari-deploy-entry" && bash -n "$entry_staging/shim/ssh" && bash -n "$entry_staging/shim/scp" && chmod -R u=rwX,go=rX "$entry_staging" && { [[ "$(id -u)" -ne 0 ]] || chown -R root:root "$entry_staging"; } && rm -rf "$entry_library.old" && mv "$entry_library" "$entry_library.old"; then
    if mv "$entry_staging" "$entry_library"; then
      rm -rf "$entry_library.old"
      echo "CI_DEPLOY_ENTRY_UPDATED $entry_library from $commit"
    else
      mv "$entry_library.old" "$entry_library"
      echo "CI_DEPLOY_ENTRY_UPDATE_FAILED: kept the installed deploy entry in $entry_library" >&2
    fi
  else
    rm -rf "$entry_staging"
    echo "CI_DEPLOY_ENTRY_UPDATE_FAILED: kept the installed deploy entry in $entry_library" >&2
  fi
fi

instance_value() {
  /usr/bin/python3 -I - "$repo/scripts/delivery-mode/instances/$instance_name.json" "$1" <<'PY'
import json, sys
value = json.load(open(sys.argv[1]))
for key in sys.argv[2].split('.'):
    value = value[key]
print(value)
PY
}

program="${HIMAWARI_DEPLOY_PROGRAM:-$(instance_value deployProgram)}" || refuse INSTANCE_UNREADABLE "$instance_name has no deployProgram"
case "$program" in
  folder) exec /usr/bin/python3 -I "$repo/scripts/deploy/deploy.py" deploy <&3 3<&- ;;
  packet) ;;
  *) refuse PROGRAM_UNKNOWN "deployProgram must be folder or packet, not $program" ;;
esac

remote() {
  "$ssh_bin" -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "root@$host" "$@"
}

unit_path="$(instance_value fixedByTemplate.unitPath)" || refuse INSTANCE_UNREADABLE "$instance_name"
releases_root="$(instance_value fixedByTemplate.releasesRoot)" || refuse INSTANCE_UNREADABLE "$instance_name"
unit_name="$(instance_value fixedByTemplate.unit)" || refuse INSTANCE_UNREADABLE "$instance_name"
leave_folders() {
  remote "! test -L '${releases_root%/*}/current' || /usr/bin/python3 -I '$repo/scripts/deploy/deploy.py' leave-folders" || refuse FOLDERS_NOT_LEFT "the release that runs is named by ${releases_root%/*}/current, and the unit and configuration could not be written back for this way of deploying" 3
}

release_pattern="$releases_root/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}"
release_commits="$output_root/release-commits"

running_commit() {
  local name="${1##*/}" recorded short
  if [[ -f "$release_commits/$name" ]]; then
    recorded="$(head -c 40 "$release_commits/$name")"
    if [[ "$recorded" =~ ^[0-9a-f]{40}$ ]]; then
      git -C "$repo" rev-parse --verify --quiet "$recorded^{commit}"
      return
    fi
  fi
  short="${name##*-}"
  [[ "$short" =~ ^[0-9a-f]{7,40}$ ]] || return 1
  git -C "$repo" rev-parse --verify --quiet "$short^{commit}"
}

free_room() {
  local free
  free="$(remote "/usr/bin/df --output=avail -B1 / | /usr/bin/tail -n 1 | /usr/bin/tr -d ' '")" || return 1
  [[ "$free" =~ ^[0-9]+$ ]] || return 1
  echo "$free"
}

report_room() {
  local free wanted
  wanted="$(/usr/bin/python3 -I -c 'import json, sys; disk = json.load(open(sys.argv[1]))["computer"]["projects"]["disk"]; print(disk["startBytes"] + disk["reserveBytes"])' "$repo/scripts/operations/computers/settings.json")" || return 0
  free="$(free_room)" || return 0
  if ((free < wanted)); then
    echo "CI_DEPLOY_ROOM_LOW free=$free wanted=$wanted: a project computer cannot start below this" >&2
  else
    echo "CI_DEPLOY_ROOM_ENOUGH free=$free wanted=$wanted"
  fi
}

ensure_computers() {
  local running_release installed status
  running_release="$(remote "grep -o -m1 -E '$release_pattern' '$unit_path'")" || refuse COMPUTERS_RELEASE_UNREADABLE "cannot read the running release from $unit_path on $host" 7
  echo "CI_DEPLOY_COMPUTERS $running_release"
  installed="$(remote "bash '$repo/scripts/operations/computers/install-computers.sh' ensure --release '$running_release' --images '$package/computer-images.json'")"
  status=$?
  echo "$installed"
  browser_unchanged=0
  [[ "$installed" != *COMPUTERS_BROWSER_UNCHANGED* ]] || browser_unchanged=1
  [[ "$status" == 0 ]] || refuse COMPUTERS_FAILED "the service is up, but each user's computer service did not install or start; see journalctl -u himawari-computers on $host" 7
}

walk_browser() {
  remote "bash '$repo/scripts/operations/browser-walk.sh' $1"
}

check_browser() {
  local walked again
  echo "CI_DEPLOY_BROWSER_WALK"
  walk_browser "" && return 0
  walked=$?
  if [[ "$walked" == 1 ]]; then
    echo "CI_DEPLOY_BROWSER_SITES_FAILED: some sites did not pass, and none of them passed before this release either; the daily walk reports them" >&2
    return 0
  fi
  [[ "$walked" == 3 ]] || refuse BROWSER_NOT_CHECKED "the release runs, but the browser walk itself stopped with $walked; see the OPS_REFUSED line above" 10
  if [[ "$browser_unchanged" == 1 ]]; then
    echo "CI_DEPLOY_BROWSER_UNCHANGED: this release runs the same browser as the one before it, so there is nothing to go back to; the same sites are walked once more" >&2
    walk_browser --same-questions
    again=$?
    [[ "$again" == 0 || "$again" == 1 ]] && return 0
    refuse BROWSER_BROKEN "the release runs with the same browser as before, but that browser did worse twice on sites it used to open" 10
  fi
  if ! remote "bash '$repo/scripts/operations/computers/install-computers.sh' go-back --release '$1'"; then
    refuse BROWSER_BROKEN "the release runs, but the browser got worse and there was no earlier browser to go back to" 10
  fi
  walk_browser --same-questions
  again=$?
  ensure_computers
  if [[ "$again" == 0 || "$again" == 1 ]]; then
    walk_browser --same-questions
    again=$?
    if [[ "$again" == 0 || "$again" == 1 ]]; then
      echo "CI_DEPLOY_BROWSER_SITE_RECOVERED: the browser of this release opened the same sites when it was asked again after the one before it, so the first miss was not its doing and it keeps running" >&2
      return 0
    fi
    remote "bash '$repo/scripts/operations/computers/install-computers.sh' go-back --release '$1'" || refuse BROWSER_BROKEN "the release runs, but its browser did worse twice and the one before it did not come back" 10
    refuse BROWSER_WENT_BACK "the release runs, but its browser did worse twice than the one before on the same sites, so the browser before it is running again" 10
  fi
  refuse BROWSER_BROKEN "the release runs, but the browser does not pass, and neither does the one before it on the same sites" 10
}

packages="$output_root/incoming-package"
package="$packages/unpacked"
trap 'rm -rf "$packages"' EXIT
receive_package() {
  echo "CI_DEPLOY_PACKAGE"
  rm -rf "$packages"
  mkdir -p "$packages" || refuse PACKAGE_REFUSED "cannot write $packages" 3
  /usr/bin/python3 -I "$here/release-package/package.py" unpack - "$package" --tree "$(git -C "$repo" rev-parse "$commit^{tree}")" <&3 || refuse PACKAGE_REFUSED "the release package has to come in on standard input and hold exactly the content of $commit; see the RELEASE_PACKAGE_REFUSED line above" 3
  exec 3<&-
}

since_read_from_host=0
if [[ -z "$since" ]]; then
  since_read_from_host=1
  leave_folders
  running_dir="$(remote "grep -o -m1 -E '$release_pattern' '$unit_path'")" || refuse RUNNING_UNREADABLE "cannot read the running release from $unit_path on $host"
  since="$(running_commit "$running_dir")" || refuse RUNNING_COMMIT_UNKNOWN "running release $running_dir is neither named after a commit in this checkout nor recorded under $release_commits; pass HIMAWARI_DEPLOY_SINCE"
fi
echo "CI_DEPLOY_RUNNING $since"

if [[ "$since" == "$commit" ]]; then
  echo "CI_DEPLOY_SKIPPED already-running"
  if [[ "$since_read_from_host" == 1 ]]; then
    receive_package
    ensure_computers
    check_browser "$running_dir"
  fi
  exit 0
fi
if git -C "$repo" merge-base --is-ancestor "$commit" "$since"; then
  echo "CI_DEPLOY_SKIPPED running-is-newer"
  exit 0
fi
git -C "$repo" merge-base --is-ancestor "$since" "$commit" || refuse SINCE_NOT_ANCESTOR "$since is not an ancestor of $commit"

if [[ "${HIMAWARI_DEPLOY_FORCE:-0}" != 1 ]]; then
  deployable="$(git -C "$repo" diff --name-only "$since" "$commit" | grep -v -E '^(docs/|clients/|test/|\.agents/|\.claude/|\.github/|[^/]+\.md$)' || true)"
  if [[ -z "$deployable" ]]; then
    echo "CI_DEPLOY_SKIPPED no-deployable-files-changed"
    exit 0
  fi
fi

leave_folders
previous_packet="$(find "$output_root" -mindepth 1 -maxdepth 1 -type d -name '*-change-packet-*' -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-)"
echo "CI_DEPLOY_LAST_FAILURE_REPORT ${previous_packet:-none}"

rollback_unfinished() {
  local last_deploy
  last_deploy="$(find "$1/run-logs" -maxdepth 1 -type f -name 'deploy-*.log' 2>/dev/null | sort | tail -1)"
  [[ -n "$last_deploy" ]] || return 1
  grep -q '^DEPLOY_RESULT {"result":"recovery-failed"' "$last_deploy" || return 1
  ! grep -qs '^ROLLBACK_PASSED ' "$1"/run-logs/rollback-*.log
}

paused_backup_timers=""
resume_backup_timers() {
  [[ -n "$paused_backup_timers" ]] || return 0
  if remote "/usr/bin/systemctl start $paused_backup_timers"; then
    echo "CI_DEPLOY_BACKUP_TIMERS_RESUMED $paused_backup_timers"
  else
    echo "CI_DEPLOY_BACKUP_TIMERS_NOT_RESUMED: start $paused_backup_timers on $host by hand; the backup check pushes an alert after its age limit" >&2
  fi
  paused_backup_timers=""
}
prepare_log=""
handoff_pid=""
handoff_samples=""
on_exit() {
  [[ -z "$handoff_pid" ]] || kill -TERM "$handoff_pid" 2>/dev/null || true
  resume_backup_timers
  [[ -z "$prepare_log" ]] || rm -f "$prepare_log"
  rm -rf "$packages"
}
trap on_exit EXIT

receive_package

remote "/usr/bin/python3 -I - ${previous_packet:+'$previous_packet'}" < "$here/last-failure-report.py" || echo "CI_DEPLOY_LAST_FAILURE_REPORT_UNAVAILABLE" >&2

writeback_background="${HIMAWARI_DEPLOY_DIRTY_BACKGROUND_BYTES:-4194304}"
writeback_ceiling="${HIMAWARI_DEPLOY_DIRTY_BYTES:-16777216}"
room_to_deploy="${HIMAWARI_DEPLOY_ROOM_BYTES:-12884901888}"
backup_wait_seconds="${HIMAWARI_DEPLOY_BACKUP_WAIT_SECONDS:-2700}"

echo "CI_DEPLOY_STALE_BACKUP"
remote "for unit in \$(/usr/bin/systemctl list-units --type=service --state=active --plain --no-legend 'run-*' | cut -d' ' -f1); do /usr/bin/systemctl show -p ExecStart \"\$unit\" | grep -q 'himawari-backup run --reason pre-deploy' && echo \"CI_DEPLOY_STALE_BACKUP_STOPPED \$unit\" && /usr/bin/systemctl stop \"\$unit\"; done; true" || echo "CI_DEPLOY_STALE_BACKUP_UNCHECKED: a backup left by a cancelled deploy may still hold the backup lock on $host" >&2

echo "CI_DEPLOY_WRITEBACK"
remote "printf 'vm.dirty_background_bytes = %s\\nvm.dirty_bytes = %s\\n' '$writeback_background' '$writeback_ceiling' > /etc/sysctl.d/60-himawari-writeback.conf && /usr/sbin/sysctl -q -p /etc/sysctl.d/60-himawari-writeback.conf && uid=\$(id -u himawari-build) && /usr/bin/systemctl set-property user-\${uid}.slice IOReadBandwidthMax= IOWriteBandwidthMax= CPUWeight=20 && /usr/sbin/sysctl vm.dirty_background_bytes vm.dirty_bytes && /usr/bin/systemctl show user-\${uid}.slice -p IOReadBandwidthMax -p IOWriteBandwidthMax -p CPUWeight" || echo "CI_DEPLOY_WRITEBACK_NOT_APPLIED: unwritten data on $host is not capped, so a large write can make the live database wait seconds for each commit" >&2

if remote "test -f /etc/himawari-backup/settings.json"; then
  remote "bash '$repo/scripts/operations/backup/install-backup.sh' refresh" || refuse BACKUP_REFRESH_FAILED "could not update /usr/local/sbin/himawari-backup and its timers on $host" 6
  remote "/usr/bin/systemctl stop himawari-backup.timer himawari-backup-drill.timer" || refuse BACKUP_TIMERS_NOT_PAUSED "could not stop the hourly backup and the restore drill timers on $host, so one could open the database in the middle of the deploy" 6
  paused_backup_timers="himawari-backup.timer himawari-backup-drill.timer"
  echo "CI_DEPLOY_BACKUP_TIMERS_PAUSED $paused_backup_timers"
  echo "CI_DEPLOY_BACKUP_START"
  remote "/usr/bin/systemd-run --quiet --wait --collect --pipe -p Nice=19 -p CPUWeight=20 /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason pre-deploy --wait-seconds $backup_wait_seconds" || refuse BACKUP_FAILED "the backup before deploying failed, so nothing was deployed; see journalctl -t himawari-backup or run himawari-backup run --reason pre-deploy on $host" 6
else
  echo "CI_DEPLOY_BACKUP_NOT_INSTALLED: no /etc/himawari-backup/settings.json on $host; install it with scripts/operations/backup/install-backup.sh" >&2
fi

if [[ -n "$previous_packet" ]] && rollback_unfinished "$previous_packet" && [[ "$(remote "/usr/bin/systemctl is-active '$unit_name'" 2>/dev/null)" != active ]]; then
  echo "CI_DEPLOY_FINISH_ROLLBACK $previous_packet"
  bash "$here/rollback.sh" "$previous_packet" || refuse ROLLBACK_NOT_FINISHED "the last deploy's rollback had not finished and $unit_name is not running; running the rollback again failed too, see $previous_packet/run-logs on $host" 4
  echo "CI_DEPLOY_ROLLBACK_FINISHED $previous_packet"
fi

echo "CI_DEPLOY_ACCOUNT_ERASE_REFRESH"
remote "bash '$repo/scripts/operations/account/install-account-erase.sh' install --instance '$repo/scripts/delivery-mode/instances/$instance_name.json'" || refuse ACCOUNT_ERASE_REFRESH_FAILED "could not install the program that erases everything after a deleted account's seven days on $host" 3

if remote "test -f /etc/himawari-heartbeat/healthcheck-url"; then
  echo "CI_DEPLOY_HEARTBEAT_REFRESH"
  remote "bash '$repo/scripts/operations/heartbeat/install-heartbeat.sh' install --keep-url --instance '$repo/scripts/delivery-mode/instances/$instance_name.json'" || refuse HEARTBEAT_REFRESH_FAILED "could not reinstall the heartbeat and its outage push on $host; see the HEARTBEAT_ line above" 3
else
  echo "CI_DEPLOY_HEARTBEAT_NOT_INSTALLED: no /etc/himawari-heartbeat/healthcheck-url on $host; install it with scripts/operations/heartbeat/install-heartbeat.sh" >&2
fi

echo "CI_DEPLOY_DB_PERMISSIONS"
remote "cd /var/lib/himawari/state/data && for f in product.sqlite product.sqlite-wal product.sqlite-shm; do [ -e \"\$f\" ] && chmod 600 \"\$f\"; done; true" || refuse DB_PERMISSIONS_FAILED "cannot tighten the product database file modes on $host" 3

echo "CI_DEPLOY_CONFIG_DIRECTORY_OWNERSHIP"
remote 'config="$(dirname /etc/himawari/config.json)"; owner="$(stat -c %U /etc/himawari/config.json)"; [ "$owner" != root ] && chown "$owner:$owner" "$config"' || refuse CONFIG_DIRECTORY_OWNERSHIP_FAILED "cannot give the service account the configuration directory /etc/himawari on $host, so S7_HANDOVER could not write config.json.next there" 3

echo "CI_DEPLOY_NODE_OWNERSHIP"
remote "chown -R root:root /opt/himawari/node && chmod -R go-w /opt/himawari/node" || refuse NODE_OWNERSHIP_FAILED "cannot make /opt/himawari/node root-owned on $host" 3

echo "CI_DEPLOY_HOST_SYSTEM"
/usr/bin/python3 -I "$here/host-system.py" | remote "/usr/bin/python3 -I -" || refuse HOST_SYSTEM_FAILED "could not pin the next boot to the running kernel on $host; see the HOST_SYSTEM_FAILED line above" 3

if [[ -n "$previous_packet" && -f "$previous_packet/inputs/bindings.json" && -f "$previous_packet/freeze-manifest.json" ]]; then
  echo "CI_DEPLOY_PREVIOUS_CLEANUP $previous_packet"
  /usr/bin/python3 -I "$here/release-cleanup.py" "$previous_packet" apply || echo "CI_DEPLOY_PREVIOUS_CLEANUP_INCOMPLETE: leftovers of the last attempt may still block this one; see the CLEANUP_ lines above" >&2
fi

/usr/bin/python3 -I "$here/../disk-hygiene/prune-rebuildable.py" --apply --min-age-hours 1 "$(dirname "$output_root")" || echo "CI_DEPLOY_PRUNE_FAILED: materials of earlier attempts may still take room" >&2
free_bytes="$(free_room)" || refuse ROOM_UNREADABLE "cannot read how much room is left on $host" 3
echo "CI_DEPLOY_ROOM free=$free_bytes stopsBelow=$room_to_deploy"
if ((free_bytes < room_to_deploy)) && [[ "${HIMAWARI_DEPLOY_FORCE:-0}" != 1 ]]; then
  refuse ROOM_TOO_SMALL "$host has $((free_bytes / 1024 ** 2)) MiB left and a deploy only starts with $((room_to_deploy / 1024 ** 2)) MiB, so nothing was deployed and automatic deploys pause; see what takes the room with the disk-use action of production-ops, and deploy once by hand with force=1 when the fix itself has to be deployed" 11
fi

echo "CI_DEPLOY_PREPARE $commit"
prepare_log="$(mktemp)"
/usr/bin/python3 -I "$here/make-packet.py" prepare --instance "$instance_name" --host "$host" --commit "$commit" --since "$since" --package "$package" --output-root "$output_root" 2>&1 | tee "$prepare_log"
[[ "${PIPESTATUS[0]}" -eq 0 ]] || refuse PREPARE_FAILED "make-packet.py prepare did not produce a packet" 3
packet="$(sed -n 's/^PACKET_READY //p' "$prepare_log" | tail -1 | /usr/bin/python3 -I -c 'import json,sys; print(json.loads(sys.stdin.read())["packet"])')"
[[ -d "$packet" ]] || refuse PACKET_MISSING "no PACKET_READY line" 3

new_release="$(/usr/bin/python3 -I -c 'import json, re, sys; parameters = json.load(open(sys.argv[1])); name = parameters["DATE"] + "-" + parameters["LABEL"]; sys.exit(1) if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}", name) is None else print(name)' "$packet/packet-parameters.json")" || refuse RELEASE_NAME_UNREADABLE "cannot read the new release name from $packet/packet-parameters.json" 3
mkdir -p "$release_commits" && printf '%s\n' "$commit" > "$release_commits/$new_release" || refuse RELEASE_COMMIT_NOT_RECORDED "cannot record which commit $new_release is under $release_commits; the next deploy could not tell what is running" 3
echo "CI_DEPLOY_RELEASE_RECORDED $new_release $commit"

door_listen="$(instance_value door.listen)" || refuse INSTANCE_UNREADABLE "$instance_name has no door.listen"
door_host="${door_listen%:*}"
door_port="${door_listen##*:}"
door() {
  remote "/usr/bin/python3 -I '$repo/scripts/operations/door/door.py' $1 --instance '$repo/scripts/delivery-mode/instances/$instance_name.json'"
}
echo "CI_DEPLOY_DOOR_INSTALL"
door install || refuse DOOR_INSTALL_FAILED "could not install or refresh the door in front of the service on $host; see the DOOR_FAILED line above" 3

handoff_start() {
  local authority
  authority="$(remote "/usr/bin/python3 -I - '$(instance_value fixedByTemplate.config)'" <<'PY'
import json, sys, urllib.parse
print(urllib.parse.urlsplit(json.load(open(sys.argv[1]))['publicOrigin']).netloc)
PY
)" || refuse HANDOFF_PROBE_NOT_STARTED "cannot read the public origin from the service configuration on $host, so nothing could tell whether the app notices this deploy" 3
  handoff_samples="$packet/run-logs/handoff-probe-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
  /usr/bin/python3 -I "$here/handoff_probe.py" run --connect-host "$door_host" --port "$door_port" --authority "$authority" --request-timeout "$(instance_value handoffProbe.cloudflareOriginTimeoutSeconds)" --interval "$(instance_value handoffProbe.intervalSeconds)" --samples "$handoff_samples" &
  handoff_pid=$!
  echo "CI_DEPLOY_HANDOFF_PROBE_STARTED pid=$handoff_pid samples=$handoff_samples"
}

handoff_finish() {
  [[ -n "$handoff_pid" ]] || return 0
  kill -TERM "$handoff_pid" 2>/dev/null
  wait "$handoff_pid" 2>/dev/null
  handoff_pid=""
  /usr/bin/python3 -I "$here/handoff_probe.py" report --samples "$handoff_samples" --swift "$repo/$(instance_value handoffProbe.appGraceSource)"
}

handoff_start
echo "CI_DEPLOY_START $packet"
HIMAWARI_DEPLOY_ON_FAILURE="${HIMAWARI_DEPLOY_ON_FAILURE:-rollback}" bash "$here/deploy.sh" "$packet"
deploy_code=$?
if [[ "$deploy_code" -ne 0 ]]; then
  handoff_finish
  echo "CI_DEPLOY_FAILED exit=$deploy_code" >&2
  ( ensure_computers ) || echo "CI_DEPLOY_COMPUTERS_NOT_RESTARTED: the deploy failed and each user's computer service did not start again on the release that runs now" >&2
  exit 4
fi

echo "CI_DEPLOY_DOOR_OPEN"
door start || { handoff_finish; refuse DOOR_NOT_OPEN "the new release runs on its socket, but the door in front of it did not open on $door_listen; see the DOOR_FAILED line above" 5; }

echo "CI_DEPLOY_READBACK"
for attempt in $(seq 1 24); do
  if [[ "$(remote "/usr/bin/systemctl is-active '$unit_name'" 2>/dev/null)" == active ]] && remote "curl -fsS -o /dev/null --max-time 5 http://$door_listen/health/ready" 2>/dev/null; then
    echo "CI_DEPLOY_READY $commit"
    handoff_noticed=0
    handoff_finish || handoff_noticed=1
    ensure_computers
    report_room
    check_browser "$(remote "grep -o -m1 -E '$release_pattern' '$unit_path'")"
    [[ "$handoff_noticed" -eq 0 ]] || refuse HANDOFF_GAP_OVER "the new release runs, but the app would have noticed the switch; see the HANDOFF_GAP line above" 9
    exit 0
  fi
  sleep 5
done
handoff_finish
echo "CI_DEPLOY_NOT_READY: $unit_name is not active or /health/ready did not answer within 120 seconds" >&2
( ensure_computers ) || echo "CI_DEPLOY_COMPUTERS_NOT_RESTARTED: each user's computer service did not start again on the release that runs now" >&2
exit 5
