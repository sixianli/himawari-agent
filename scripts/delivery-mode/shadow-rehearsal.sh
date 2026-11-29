#!/bin/bash
set -Eeuo pipefail
trap 'echo "SCRIPT_COMMAND_FAILED file=${BASH_SOURCE[0]} line=$LINENO exit=$? command=$BASH_COMMAND" >&2' ERR
umask 077

here="$(cd "$(dirname "$0")" && pwd)"
packet="${1:?usage: shadow-rehearsal.sh <frozen packet directory> | --boot-only}"
boot_only=0
[[ "$packet" != --boot-only ]] || boot_only=1
state_root="${HIMAWARI_SHADOW_STATE_ROOT:-/var/lib/himawari/state}"
shadow_parent="${HIMAWARI_SHADOW_PARENT:-/var/lib}"
unit="${HIMAWARI_SHADOW_UNIT:-himawari-prod.service}"
memory_max="${HIMAWARI_SHADOW_MEMORY_MAX:-6G}"
tools="${HIMAWARI_SHADOW_TOOLS:-/usr/bin}"
nspawn="$tools/systemd-nspawn"
nsenter="$tools/nsenter"
machinectl="$tools/machinectl"
systemctl="$tools/systemctl"
systemd_run="$tools/systemd-run"
sandbox_programs="${HIMAWARI_SHADOW_SANDBOX_PROGRAMS:-/usr/bin/bwrap /usr/local/libexec/bubblewrap-0.11.2/bwrap}"
unshare="$tools/unshare"
mount="$tools/mount"
mkfs="${HIMAWARI_SHADOW_SBIN:-/usr/sbin}/mkfs.ext4"
findmnt="$tools/findmnt"
proc_filesystems="${HIMAWARI_SHADOW_PROC_FILESYSTEMS:-/proc/filesystems}"
loop_control="${HIMAWARI_SHADOW_LOOP_CONTROL:-/dev/loop-control}"
upper_size="${HIMAWARI_SHADOW_UPPER_SIZE:-8G}"
machine="himawari-shadow"
boot_wait="${HIMAWARI_SHADOW_BOOT_WAIT:-300}"
service_wait="${HIMAWARI_SHADOW_SERVICE_WAIT:-120}"
service_settle="${HIMAWARI_SHADOW_SERVICE_SETTLE:-30}"
probe_timeout="${HIMAWARI_SHADOW_PROBE_TIMEOUT:-15}"
lease_wait_max="${HIMAWARI_SHADOW_LEASE_WAIT_MAX:-180}"
masked_units="${HIMAWARI_SHADOW_MASKED_UNITS:-oracle-keepalive.service cloudflared.service himawari-computers.service}"
config="${HIMAWARI_SHADOW_CONFIG:-/etc/himawari/config.json}"
workspace="${HIMAWARI_SHADOW_WORKSPACE:-/var/lib/himawari/workspace}"
inside_root="${HIMAWARI_SHADOW_INSIDE_ROOT:-}"
user_disk_roots="${HIMAWARI_SHADOW_USER_DISK_ROOTS:-/var/lib/himawari-computers/computers}"
pinned_files="${HIMAWARI_SHADOW_PINNED_FILES:-$config /etc/systemd/system/himawari-prod.service $state_root/deployment/capability-deployment.json $state_root/deployment/startup-attestation.json}"
system_tree="${HIMAWARI_SHADOW_SYSTEM_TREE:-/usr}"
socat="$tools/socat"
old_stop="${HIMAWARI_SHADOW_OLD_STOP:-forced}"
agent_pattern="${HIMAWARI_SHADOW_AGENT_PATTERN:-/agent-service/dist/main[.]js}"
inside_pgrep="${HIMAWARI_SHADOW_INSIDE_PGREP:-/usr/bin/pgrep}"
inside_kill="${HIMAWARI_SHADOW_INSIDE_KILL:-/usr/bin/kill}"
inside_journalctl="${HIMAWARI_SHADOW_INSIDE_JOURNALCTL:-/usr/bin/journalctl}"
egress_pids=()
shadow=""
booted=0
launcher=""

fail() {
  echo "SHADOW_REHEARSAL_FAILED $1: $2" >&2
  exit 1
}

launcher_alive() {
  [[ -n "$launcher" && -r "/proc/$launcher/stat" && "$(cut -d' ' -f3 "/proc/$launcher/stat" 2> /dev/null)" != Z ]]
}

finish() {
  for pid in "${egress_pids[@]}"; do kill "$pid" 2> /dev/null || true; done
  if [[ "$booted" -eq 1 ]]; then
    "$machinectl" terminate "$machine" > /dev/null 2>&1 || true
    for _ in $(seq 1 60); do
      "$machinectl" show "$machine" > /dev/null 2>&1 || break
      sleep 1
    done
    for _ in $(seq 1 60); do
      launcher_alive || break
      sleep 1
    done
  fi
  if [[ -n "$shadow" && -d "$shadow" ]]; then
    rm -rf --one-file-system "$shadow" || echo "SHADOW_CLEANUP_INCOMPLETE $shadow" >&2
  fi
}
trap finish EXIT

[[ "$boot_only" -eq 1 || -d "$packet" ]] || fail PACKET_MISSING "$packet"
[[ "$old_stop" == forced || "$old_stop" == clean ]] || fail OLD_STOP_INVALID "HIMAWARI_SHADOW_OLD_STOP is $old_stop; use forced (the old release is killed at its stop deadline, as on production) or clean"
[[ "$boot_only" -eq 0 || -n "${HIMAWARI_SHADOW_SERVICE_SETTLE:-}" ]] || service_settle=120
egress="$(/usr/bin/python3 -I - "$config" <<'PY2'
import json, os, sys, urllib.parse
path = sys.argv[1]
if not os.path.exists(path):
    sys.exit(0)
identity = json.load(open(path)).get('identity') or {}
if identity.get('kind') != 'built-in' and identity.get('jwksUrl'):
    url = urllib.parse.urlsplit(identity['jwksUrl'])
    print(url.hostname, url.port or 443)
PY2
)" || fail CONFIG_UNREADABLE "could not read the identity key address from $config"
[[ -z "$egress" || -x "$socat" ]] || fail EGRESS_TOOL_MISSING "$socat is needed to let the shadow fetch the identity keys"
[[ -d "$state_root" ]] || fail STATE_MISSING "$state_root"
if [[ ! -x "$nspawn" || ! -x "$machinectl" ]]; then
  echo "SHADOW_INSTALL systemd-container"
  /usr/bin/apt-get install -y -qq --no-install-recommends systemd-container > /dev/null || fail TOOLS_MISSING "could not install systemd-container"
fi
if "$machinectl" show "$machine" > /dev/null 2>&1; then
  echo "SHADOW_LEFTOVER_MACHINE $machine"
  "$machinectl" terminate "$machine" > /dev/null 2>&1 || true
  for _ in $(seq 1 60); do
    "$machinectl" show "$machine" > /dev/null 2>&1 || break
    sleep 1
  done
fi
for leftover in "$shadow_parent"/himawari-shadow.*; do
  [[ -d "$leftover" ]] || continue
  echo "SHADOW_LEFTOVER_REMOVED $leftover"
  rm -rf --one-file-system "$leftover" || fail LEFTOVER_STUCK "could not remove $leftover from an earlier rehearsal"
done

/usr/sbin/modprobe overlay > /dev/null 2>&1 || true
/usr/sbin/modprobe loop > /dev/null 2>&1 || true
echo "SHADOW_HOST arch=$(uname -m) kernel=$(uname -r) overlay=$(grep -qw overlay "$proc_filesystems" && echo yes || echo no) loop=$([[ -e "$loop_control" ]] && echo yes || echo no) memAvailableKiB=$(awk '/^MemAvailable:/{print $2}' /proc/meminfo) nspawn=$("$nspawn" --version 2>/dev/null | head -1 | tr ' ' '_')"
grep -qw overlay "$proc_filesystems" || fail OVERLAY_UNSUPPORTED "this kernel has no overlay filesystem"
[[ -e "$loop_control" ]] || fail LOOP_UNSUPPORTED "this kernel has no loop devices"
submounts="$("$findmnt" -rn -o TARGET,FSTYPE | awk '$1 != "/" && $1 !~ "^/boot(/|$)" && $2 ~ /^(ext[234]|xfs|btrfs|f2fs|zfs)$/ {print $1}')"
not_copied=""
left_out=0
while IFS= read -r submount; do
  [[ -n "$submount" ]] || continue
  needed=1
  for root in $user_disk_roots; do
    [[ "$submount" != "$root"/* ]] || needed=0
  done
  if [[ "$needed" -eq 1 ]]; then not_copied+="$submount "; else left_out=$(( left_out + 1 )); fi
done <<< "$submounts"
[[ "$left_out" -eq 0 ]] || echo "SHADOW_USER_DISKS_LEFT_OUT $left_out under $user_disk_roots (each user's computer keeps its home folder on its own disk image; no deploy step reads them, so the shadow machine starts without them)"
[[ -z "$not_copied" ]] || fail SUBMOUNTS_NOT_COPIED "these filesystems are mounted under / and would be missing from the shadow machine: $not_copied"

upper_bytes="$(numfmt --from=iec "$upper_size")"
needed=$(( $(du -sb "$state_root" | cut -f1) * 2 + upper_bytes + 1073741824 ))
available=$(df --output=avail -B1 "$shadow_parent" | tail -1 | tr -d ' ')
[[ "$available" -ge "$needed" ]] || fail DISK_LOW "need $needed bytes under $shadow_parent, have $available"

shadow="$(mktemp -d "$shadow_parent/himawari-shadow.XXXXXX")"
mkdir "$shadow/state"
echo "SHADOW_COPY_START $(date -u +%Y-%m-%dT%H:%M:%SZ)"
/usr/bin/python3 -I "$here/shadow-copy.py" "$state_root" "$shadow/state" > "$shadow/copy.log" || fail COPY_FAILED "could not copy $state_root"
cat "$shadow/copy.log"
echo "SHADOW_COPY_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"

lease_expiry="$(sed -n 's/^SHADOW_COPY_LEASE_EXPIRES //p' "$shadow/copy.log" | tail -1)"
if [[ -n "$lease_expiry" ]]; then
  lease_wait=$(( $(date -d "$lease_expiry" +%s) - $(date +%s) + 2 ))
  (( lease_wait <= lease_wait_max )) || fail LEASE_TOO_LONG "the copied database holds a live service lease until $lease_expiry, more than $lease_wait_max seconds away"
  if (( lease_wait > 0 )); then
    echo "SHADOW_LEASE_WAIT ${lease_wait}s: the copied database still holds the running service's lease until $lease_expiry; the old release in the shadow would be refused with PORT_CONFLICT until it lapses"
    sleep "$lease_wait"
  fi
fi

mkdir "$shadow/layer" "$shadow/root" "$shadow/journal" "$shadow/egress"
workspace_bind=("--bind-ro=$system_tree")
echo "SHADOW_SYSTEM_TREE_READ_ONLY $system_tree (its programs keep the real device and inode that the tool bindings recorded on the host; the overlay would show another device)"
if [[ -d "$workspace" ]]; then
  workspace_bind+=("--bind-ro=$workspace")
  echo "SHADOW_WORKSPACE_READ_ONLY $workspace (seen with its real device and inode, which the directory grant names; the overlay would show another device)"
fi
while IFS= read -r sandbox_root; do
  [[ -n "$sandbox_root" && "$sandbox_root" != "$workspace" ]] || continue
  workspace_bind+=("--bind-ro=$sandbox_root")
  echo "SHADOW_SANDBOX_ROOT_READ_ONLY $sandbox_root (a root the old release's sandbox binding checks by device and inode at start; the overlay or the state copy would show others)"
done < <(/usr/bin/python3 -I - "$config" <<'PY'
import json, os, sys
try:
    with open(sys.argv[1], encoding="utf-8") as handle:
        snapshot_path = json.load(handle)["capabilityDeployment"]["snapshotPath"]
    with open(snapshot_path, encoding="utf-8") as handle:
        capabilities = json.load(handle)["capabilities"]
except (OSError, ValueError, KeyError, TypeError):
    sys.exit(0)
seen = []
for capability in capabilities if isinstance(capabilities, list) else []:
    binding = capability.get("binding") if isinstance(capability, dict) else None
    value = binding.get("value") if isinstance(binding, dict) else None
    for root in (value.get("roots") or []) if isinstance(value, dict) else []:
        path = root.get("canonicalPath") if isinstance(root, dict) else None
        if isinstance(path, str) and os.path.isabs(path) and "\n" not in path and os.path.isdir(path) and path not in seen:
            seen.append(path)
for path in seen:
    print(path)
PY
)
egress_spec=""
number=0
while read -r egress_host egress_port; do
  [[ -n "$egress_host" ]] || continue
  number=$(( number + 1 ))
  "$socat" "UNIX-LISTEN:$shadow/egress/$number.sock,fork,mode=600" "TCP:$egress_host:$egress_port" > "$shadow/egress/$number.log" 2>&1 &
  egress_pids+=("$!")
  egress_spec+="$number $egress_host $egress_port"$'\n'
  echo "SHADOW_EGRESS_ALLOWED $egress_host:$egress_port (the identity keys the service fetches before it starts listening; every other address stays unreachable)"
done <<< "$egress"
if [[ -d /var/log/journal ]]; then
  [[ "$(id -u)" -ne 0 ]] || chown --reference=/var/log/journal "$shadow/journal"
  chmod --reference=/var/log/journal "$shadow/journal"
fi
truncate -s "$upper_size" "$shadow/upper.img"
"$mkfs" -q -F -m 0 "$shadow/upper.img" > /dev/null || fail UPPER_LAYER_FAILED "could not make the throwaway layer file $shadow/upper.img"

boot_started="$(date +%s)"
echo "SHADOW_BOOT_START"
"$unshare" --mount --propagation private /bin/bash -c '
set -e
"$1" -o loop "$2/upper.img" "$2/layer"
mkdir "$2/layer/upper" "$2/layer/work"
[ "$(id -u)" -ne 0 ] || chown --reference=/ "$2/layer/upper"
chmod --reference=/ "$2/layer/upper"
"$1" -t overlay overlay -o "lowerdir=/,upperdir=$2/layer/upper,workdir=$2/layer/work" "$2/root"
if [ -f "$2/root/etc/fstab" ]; then
  grep -vE "^[[:space:]]*(#|$)" "$2/root/etc/fstab" | sed "s/^/SHADOW_FSTAB_DROPPED /" || true
  : > "$2/root/etc/fstab"
fi
if [ -d "$2/root/etc/cloud" ]; then
  : > "$2/root/etc/cloud/cloud-init.disabled"
fi
for masked in $3; do
  ln -sfn /dev/null "$2/root/etc/systemd/system/$masked"
  echo "SHADOW_UNIT_MASKED $masked"
done
printf "%s" "$4" | while read -r number host port; do
  [ -n "$number" ] || continue
  printf "127.0.1.%s %s\n" "$number" "$host" >> "$2/root/etc/hosts"
  mkdir -p "$2/root/etc/systemd/system/multi-user.target.wants"
  printf "[Unit]\nDescription=Shadow relay to %s\nBefore=himawari-prod.service\n\n[Service]\nExecStart=/usr/bin/socat TCP-LISTEN:%s,bind=127.0.1.%s,fork,reuseaddr UNIX-CONNECT:/run/himawari-shadow-egress/%s.sock\n\n[Install]\nWantedBy=multi-user.target\n" "$host" "$port" "$number" "$number" > "$2/root/etc/systemd/system/himawari-shadow-egress-$number.service"
  ln -sfn ../himawari-shadow-egress-$number.service "$2/root/etc/systemd/system/multi-user.target.wants/himawari-shadow-egress-$number.service"
done
shift 4
exec "$@"
' shadow-root "$mount" "$shadow" "$masked_units" "$egress_spec" "$nspawn" --quiet --directory="$shadow/root" --private-network --link-journal=no --machine="$machine" --hostname="$(hostname)" --console=pipe --bind="$shadow/state:$state_root" --bind="$shadow/journal:/var/log/journal" --bind="$shadow/egress:/run/himawari-shadow-egress" "${workspace_bind[@]}" --property="MemoryMax=$memory_max" --boot < /dev/null > "$shadow/boot.log" 2>&1 9>&- &
launcher=$!
booted=1
leader=""
find_leader() {
  [[ -n "$leader" ]] && return 0
  leader="$("$machinectl" show "$machine" -p Leader --value 2> /dev/null || true)"
  [[ "$leader" =~ ^[1-9][0-9]*$ ]] || { leader=""; return 1; }
}
probe() {
  find_leader || return 1
  timeout "$probe_timeout" "$nsenter" --target="$leader" --mount --uts --ipc --net --pid --cgroup -- "$systemctl" "$@"
}
look() {
  find_leader || return 1
  timeout "$probe_timeout" "$nsenter" --target="$leader" --mount --uts --ipc --net --pid --cgroup -- "$@"
}
stuck_units() {
  find_leader || true
  echo "leader: ${leader:-unknown} wchan=$(cat "/proc/${leader:-0}/wchan" 2>&1) stack=$(timeout "$probe_timeout" cat "/proc/${leader:-0}/stack" 2>&1 | head -12 | tr -s " \n" " ")"
  echo "jobs: $(probe list-jobs --no-pager --no-legend 2>&1 | head -20 | tr -s ' \n' ' ')"
  echo "failed: $(probe --failed --no-pager --no-legend 2>&1 | head -20 | tr -s ' \n' ' ')"
  echo "processes: $(look /bin/ps -eo pid,stat,wchan:24,etimes,args --no-headers 2>&1 | head -40 | cut -c1-160 | tr -s ' \n' ' ')"
  echo "journal: $(look /usr/bin/journalctl -b --no-pager -q -o short-monotonic -n 60 2>&1 | cut -c1-240 | tr '\n' '|')"
  echo "console: $(console_tail)"
}
console_tail() {
  sed 's/\x1b\[[0-9;?]*[A-Za-z]//g; s/\r//g' "$shadow/boot.log" | grep -v '^[[:space:]]*$' | tail -40 | cut -c1-200 | tr '\n' '|'
}
boot_exit() {
  local status=0
  wait "$launcher" 2> /dev/null || status=$?
  launcher=""
  echo "nspawn exit=$status"
  echo "host journal: $(timeout "$probe_timeout" /usr/bin/journalctl --no-pager -q -o short-monotonic --since "@$boot_started" -k -t systemd -t systemd-machined -t systemd-nspawn -n 40 2>&1 | grep -iE 'shadow|nspawn|machine|oom|killed|memory' | tail -20 | cut -c1-240 | tr '\n' '|')"
  echo "console: $(console_tail)"
}
service_report() {
  echo "service: $(probe show "$unit" --no-pager -p ActiveState -p SubState -p Result -p MainPID -p NRestarts -p ExecMainStatus 2>&1 | tr '\n' ' ')"
  echo "service journal: $(look /usr/bin/journalctl -u "$unit" -n 80 --no-pager -q -o short-monotonic 2>&1 | cut -c1-300 | tr '\n' '|')"
}
deadline=$(( SECONDS + boot_wait ))
state=""
while (( SECONDS < deadline )); do
  launcher_alive || fail BOOT_EXITED "the shadow machine exited while booting; $(boot_exit)"
  state="$(probe is-system-running 2> /dev/null || true)"
  [[ "$state" == running || "$state" == degraded ]] && break
  [[ "$state" == maintenance ]] && fail BOOT_EMERGENCY "the shadow machine fell into emergency mode while booting; $(stuck_units)"
  sleep 2
done
grep -E '^SHADOW_(FSTAB_DROPPED|UNIT_MASKED) ' "$shadow/boot.log" || true
[[ "$state" == running || "$state" == degraded ]] || fail BOOT_TIMEOUT "the shadow machine did not finish booting in $boot_wait seconds (state ${state:-unreachable}); $(stuck_units)"
echo "SHADOW_SYSTEM_STATE $state"
deadline=$(( SECONDS + service_wait ))
active=""
while (( SECONDS < deadline )); do
  active="$(probe is-active "$unit" 2> /dev/null || true)"
  [[ "$active" == active ]] && break
  sleep 2
done
[[ "$active" == active ]] || fail OLD_SERVICE_NOT_ACTIVE "$unit did not start on the copied data (${active:-unreachable}); $(service_report); $(stuck_units)"
restarts="$(probe show "$unit" -p NRestarts --value 2> /dev/null || true)"
sleep "$service_settle"
active="$(probe is-active "$unit" 2> /dev/null || true)"
[[ "$active" == active && "$(probe show "$unit" -p NRestarts --value 2> /dev/null || true)" == "$restarts" ]] || fail OLD_SERVICE_NOT_STABLE "$unit started on the copied data but did not stay up for $service_settle seconds (${active:-unreachable}); $(service_report)"
echo "SHADOW_OLD_SERVICE_STABLE ${service_settle}s restarts=${restarts:-unknown}"
find_leader || fail LEADER_MISSING "machinectl does not name the shadow machine's first process"
echo "SHADOW_BOOTED leader=$leader"
sandbox_probe() {
  local account label program code log="${HIMAWARI_SHADOW_PROBE_LOG:-/run/himawari-shadow-sandbox-probe.log}" whole="${HIMAWARI_SHADOW_WHOLE_PROC:-/run/himawari-shadow-whole-proc}"
  account="$(probe show "$unit" -p User --value 2> /dev/null || true)"
  [[ "$account" =~ ^[a-z_][a-z0-9_-]*$ ]] || account=root
  echo "SHADOW_SANDBOX_MOUNTS $(look /bin/sh -c 'awk "\$5 ~ /^\/(proc|sys)(\/|\$)/ {print \$5 \"=\" \$6}" /proc/self/mountinfo' 2>&1 | tr '\n' ' ' | cut -c1-900)"
  echo "SHADOW_SANDBOX_SWITCHES $(look /bin/sh -c 'for key in kernel/apparmor_restrict_unprivileged_userns kernel/unprivileged_userns_clone user/max_user_namespaces; do printf "%s=%s " "$key" "$(cat /proc/sys/$key 2>&1)"; done' 2>&1 | cut -c1-400)"
  run_probe() {
    label="$1"
    code=0
    shift
    look "$systemd_run" --wait --quiet --collect --service-type=exec -p "User=$account" -p NoNewPrivileges=yes -p CapabilityBoundingSet= -p "StandardOutput=truncate:$log" -p "StandardError=append:$log" "$@" > /dev/null 2>&1 || code=$?
    echo "SHADOW_SANDBOX_PROBE $label account=$account exit=$code output=$(look /bin/cat "$log" 2>&1 | tail -4 | tr '\n' '|' | cut -c1-400)"
  }
  for program in $sandbox_programs; do
    look /usr/bin/test -x "$program" || { echo "SHADOW_SANDBOX_PROBE $program missing"; continue; }
    run_probe "$program user-namespace" "$program" --unshare-user --dev-bind / / /usr/bin/true
    run_probe "$program fresh-proc" "$program" --unshare-user --unshare-pid --ro-bind / / --dev /dev --proc /proc /usr/bin/true
    run_probe "$program fresh-proc-no-network" "$program" --unshare-user --unshare-pid --unshare-net --ro-bind / / --dev /dev --proc /proc /usr/bin/true
    run_probe "$program fresh-proc-with-hidden-paths" -p "InaccessiblePaths=-/etc/himawari" "$program" --unshare-user --unshare-pid --ro-bind / / --dev /dev --proc /proc /usr/bin/true
  done
  if look /bin/mkdir -p "$whole" > /dev/null 2>&1 && look "$mount" -t proc proc "$whole" > /dev/null 2>&1; then
    for program in $sandbox_programs; do
      look /usr/bin/test -x "$program" || continue
      run_probe "$program fresh-proc-after-whole-proc-mount" "$program" --unshare-user --unshare-pid --ro-bind / / --dev /dev --proc /proc /usr/bin/true
    done
    echo "SHADOW_WHOLE_PROC_MOUNTED $whole (the machine's own /proc has parts covered, and the kernel lets a sandbox mount a new /proc only where an uncovered one is visible; production's /proc is uncovered)"
  else
    echo "SHADOW_SANDBOX_PROBE whole-proc-mount refused"
  fi
}
sandbox_probe || true
state_written="$(find "$shadow/state" -newer "$shadow/copy.log" -type f -printf '%P\n' 2> /dev/null | awk -F/ '{print (NF > 1 ? $1 "/" $2 : $1)}' | sort | uniq -c | awk '{print $2 "=" $1}' | tr '\n' ' ')"
echo "SHADOW_OLD_START_WROTE_STATE ${state_written:-nothing} (files the old release changed in the copied state while it started, counted by folder)"
pinned_digest() {
  if [[ "$1" == host ]]; then
    [[ -e "$2" ]] || { echo absent; return 0; }
    sha256sum < "$2" | cut -d' ' -f1
  else
    look /bin/sh -c 'if [ -e "$1" ]; then sha256sum < "$1" | cut -d" " -f1; else echo absent; fi' pinned "$inside_root$2" 2> /dev/null || echo unreadable
  fi
}
restored=""
for pinned in $pinned_files; do
  host_digest="$(pinned_digest host "$pinned")"
  inside_digest="$(pinned_digest inside "$pinned")"
  [[ "$host_digest" != "$inside_digest" ]] || continue
  if [[ "$host_digest" == absent ]]; then
    look /bin/rm -f -- "$inside_root$pinned" > /dev/null 2>&1 || true
  elif [[ "$inside_digest" != absent && "$inside_digest" != unreadable ]]; then
    look /bin/sh -c 'cat > "$1"' pinned "$inside_root$pinned" < "$pinned" > /dev/null 2>&1 || true
  fi
  restored+="$pinned "
done
[[ -z "$restored" ]] || echo "SHADOW_PINNED_RESTORED_FROM_HOST $restored(the old release rewrote these when it started in the shadow, as its start step does on every start; production's files are the ones the packet froze, so the shadow gets production's bytes back before the deploy compares them)"
for pinned in $pinned_files; do
  host_digest="$(pinned_digest host "$pinned")"
  inside_digest="$(pinned_digest inside "$pinned")"
  [[ "$host_digest" == "$inside_digest" ]] || fail PINNED_FILE_DIFFERS "$pinned in the shadow is not byte for byte the host's file (host ${host_digest:0:12}, shadow ${inside_digest:0:12}), so the deploy's checks against the frozen packet would fail for a reason production does not have"
done
echo "SHADOW_PINNED_FILES_MATCH_HOST $pinned_files"
if [[ "$boot_only" -eq 1 ]]; then
  service_report | sed 's/^/SHADOW_BOOT_ONLY_REPORT /'
  echo "SHADOW_BOOT_ONLY_PASSED $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$old_stop" == forced ]]; then
  main_pid="$(probe show "$unit" -p MainPID --value 2> /dev/null || true)"
  [[ "$main_pid" =~ ^[1-9][0-9]*$ ]] || fail OLD_SERVICE_NOT_FROZEN "cannot read the first process of $unit in the shadow machine (${main_pid:-no answer})"
  agent_pid="$(look "$inside_pgrep" -P "$main_pid" -f "$agent_pattern" 2> /dev/null | head -1 || true)"
  [[ "$agent_pid" =~ ^[1-9][0-9]*$ ]] || fail OLD_SERVICE_NOT_FROZEN "process $main_pid of $unit has no child whose command line contains $agent_pattern"
  look "$inside_kill" -STOP "$agent_pid" || fail OLD_SERVICE_NOT_FROZEN "could not freeze process $agent_pid"
  echo "SHADOW_OLD_SERVICE_FROZEN pid=$agent_pid: the old release cannot finish shutting down, so its stop ends by force at the deadline, as it did on production twice; every step after the stop has to cope with what a killed service leaves behind"
fi

echo "SHADOW_DEPLOY_START $(date -u +%Y-%m-%dT%H:%M:%SZ)"
set +e
passed_environment=("PATH=$PATH" "HIMAWARI_DEPLOY_ON_FAILURE=keep" "HIMAWARI_DEPLOY_FROM_STEP=S2_STOP")
while IFS= read -r name; do
  passed_environment+=("$name=${!name}")
done < <(compgen -e | grep -E '^HIMAWARI_' | grep -vE '^HIMAWARI_(SHADOW_|DEPLOY_SHADOW_REHEARSAL$|DEPLOY_REHEARSE_ONLY$|DEPLOY_ON_FAILURE$|DEPLOY_FROM_STEP$)' | sort)
timeout 60 "$nsenter" --target="$leader" --mount --uts --ipc --net --pid --cgroup -- /bin/rm -rf -- "$(dirname "$packet")/.$(basename "$packet").deploy.lock"
timeout 2700 "$nsenter" --target="$leader" --mount --uts --ipc --net --pid --cgroup -- /usr/bin/env -i "${passed_environment[@]}" /bin/bash "$here/deploy.sh" "$packet" < /dev/null > "$shadow/deploy.log" 2>&1
code=$?
set -e
sed 's/^/SHADOW| /' "$shadow/deploy.log" | tail -200
if [[ "$code" -ne 0 ]]; then
  stopped_at="$(sed -n 's/^DEPLOY_STOPPED_AT \([A-Z0-9_]*\).*/\1/p' "$shadow/deploy.log" | tail -1)"
  while IFS= read -r report; do
    echo "SHADOW_STEP_REPORT $report $(look /bin/cat -- "$report" 2>&1 | head -c 4000 | tr '\n' ' ')"
  done < <(sed -n 's/^STEP_FAILURE_REPORT \([^ ]*\).*/\1/p' "$shadow/deploy.log" | sort -u)
  service_report | sed 's/^/SHADOW_AFTER_FAILURE /'
  fail "DEPLOY_${stopped_at:-UNKNOWN}" "the deploy failed on a copy of production; production was not touched (exit $code)"
fi
grep -q '^DEPLOY_PASSED$' "$shadow/deploy.log" || fail DEPLOY_UNFINISHED "the deploy on the copy did not print DEPLOY_PASSED"
if [[ "$old_stop" == forced ]]; then
  forced_stops="$(look "$inside_journalctl" -u "$unit" --no-pager -q -o cat 2> /dev/null | grep -cE '"event":"pair[.]stop_timeout"|with signal SIGKILL' || true)"
  [[ "$forced_stops" =~ ^[1-9][0-9]*$ ]] || fail OLD_STOP_NOT_FORCED "the old release was frozen, yet the journal of $unit shows neither pair.stop_timeout nor a process killed with SIGKILL; the rehearsal did not cover a stop that ends by force"
  echo "SHADOW_OLD_STOP_FORCED confirmed in the journal of $unit"
fi
echo "SHADOW_REHEARSAL_PASSED $(date -u +%Y-%m-%dT%H:%M:%SZ)"
