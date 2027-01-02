#!/bin/bash
set -uo pipefail
umask 022

usage() {
  cat >&2 <<'TEXT'
usage: rehearse.sh host <old commit> <checkout> [<release package of the old commit>]
       rehearse.sh backup-storm
       rehearse.sh deploy <commit> <checkout> [<release package of the commit>]
       rehearse.sh rollback
       rehearse.sh break <install|start|power> <commit> <checkout> <release package of the commit>
       rehearse.sh beside <checkout>
       rehearse.sh restore <checkout>
       rehearse.sh erase-account <checkout>
       rehearse.sh status
Run as root on a throwaway arm64 machine. host installs <old commit> the way a new production machine is set up,
off-site backup included, with local directories standing in for the object storage at Oracle and at Cloudflare; backup-storm makes
the hourly backup timer fire every few seconds; deploy sends <commit> through the same forced command GitHub uses
for production, and with a package the machine is given that package and a commit of its own that holds the same content,
because main gets a merge commit of its own too; without one the commit is from before packages and builds on the machine;
rollback restores the release that ran before the last deploy; beside opens a page in the browser that serves, walks a second
copy of the running release beside it, and fails when that page closes, a computer restarts or a firewall rule goes; restore says something, sends a file, and proves that the
weekly drill starts Himawari from Cloudflare alone, cut off from this machine and the network, and reads both back (ADR 0441); erase-account proves that a backup holds a folder nobody
registered and a computer whose disk is not mounted, and leaves out what is registered (ADR 0441), then pretends the owner deleted the
account eight days ago and proves that nothing written before is left on the disk or in the backups. deploy and rollback fail when a
timer-started backup ran while they were changing the database. break spoils a deploy from outside (ADR 0447): install kills it while
the new release is being unpacked, start makes the new release unable to start, power kills it and the service after the old
release has left and before the pointer moves; the release that ran before has to answer afterwards each time.
TEXT
  exit 64
}

here="$(cd "$(dirname "$0")" && pwd)"
base="${HIMAWARI_REHEARSAL_ROOT:-/var/lib/rehearsal-of-himawari}"
origin="$base/origin.git"
entry_library=/usr/local/lib/himawari-deploy
deploy_base=/var/lib/himawari-deploy
unit_path=/etc/systemd/system/himawari-prod.service
release_pattern='/opt/himawari/releases/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}'
backup_store="$base/object-store"
cloudflare_store="$base/cloudflare"
follow_program=/usr/local/sbin/himawari-follow
backup_storm=/etc/systemd/system/himawari-backup.timer.d/rehearsal-every-few-seconds.conf
storm_answers_within="${HIMAWARI_REHEARSAL_STORM_SECONDS:-120}"
backup_units=(-u himawari-backup.service -u himawari-backup-drill.service)

refuse() {
  echo "REHEARSAL_REFUSED $1: $2" >&2
  exit "${3:-2}"
}
step() { echo "REHEARSAL_STEP $1 $(date -u +%Y-%m-%dT%H:%M:%SZ)"; }

config_value() {
  python3 -I -c 'import json,sys; value=json.load(open(sys.argv[1])); [value := value[key] for key in sys.argv[2:]]; print(value)' /etc/himawari/config.json "$@"
}

ready_status() {
  python3 -I - /etc/himawari/config.json <<'PY'
import http.client, json, socket, sys, urllib.parse
config = json.load(open(sys.argv[1]))
section, host = config['http'], urllib.parse.urlsplit(config['publicOrigin']).netloc
if 'listenSocketPath' in section:
    connection = http.client.HTTPConnection('localhost', timeout=5)
    connection.sock = socket.socket(socket.AF_UNIX)
    connection.sock.settimeout(5)
    try:
        connection.sock.connect(section['listenSocketPath'])
    except OSError:
        print('000')
        sys.exit(0)
else:
    connection = http.client.HTTPConnection(section['listenHost'], section['listenPort'], timeout=5)
try:
    connection.request('GET', '/health/ready', headers={'Host': host})
    print(connection.getresponse().status)
except (OSError, http.client.HTTPException):
    print('000')
PY
}

wait_ready() {
  local code attempt
  for attempt in $(seq 1 60); do
    code="$(ready_status)"
    [[ "$code" == 200 ]] && return 0
    sleep 2
  done
  echo "REHEARSAL_NOT_READY last_http=$code" >&2
  journalctl -u himawari-prod.service --no-pager -n 40 >&2 || true
  return 1
}

grant_existing_workspace() {
  local checkout="$1" plan_file plan grant_id root host_id state_root release expires
  plan_file="$checkout/scripts/delivery-mode/packet-template/inputs/workspace-grant-binding.py"
  if [[ ! -f "$plan_file" ]]; then
    echo "REHEARSAL_WORKSPACE_GRANT_NOT_EXPECTED: the deploy packet reads no existing workspace grant"
    return 0
  fi
  step workspace-grant
  plan="$(python3 -I -c 'import ast,json,sys; tree=ast.parse(open(sys.argv[1]).read()); print(json.dumps(next(ast.literal_eval(node.value) for node in ast.walk(tree) if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "PLAN")))' "$plan_file")" || refuse WORKSPACE_GRANT_FAILED "no PLAN in $plan_file"
  grant_id="$(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])["grantId"])' "$plan")"
  root="$(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])["canonicalPath"])' "$plan")"
  host_id="$(config_value runPolicy coding hostId)"
  state_root="$(config_value stateRoot)"
  release="$(systemctl show -p ExecStart --value himawari-prod.service | grep -oE "$release_pattern" | head -n 1)"
  expires="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%S.000Z)"
  install -d -o himawari-prod -g himawari-prod -m 0700 "$root"
  for subdirectory in $(python3 -I -c 'import json,sys; print(" ".join(json.loads(sys.argv[1])["subdirectories"]))' "$plan"); do
    install -d -o himawari-prod -g himawari-prod -m 0700 "$root/$subdirectory"
  done
  systemctl stop himawari-prod.service
  runuser -u himawari-prod -- env -i HOME="$state_root" PATH="/opt/himawari/node/bin:/usr/bin:/bin" LANG=C.UTF-8 \
    "$release/bin/himawari" workspace grant --config /etc/himawari/config.json --directory "$root" --host-id "$host_id" --id "$grant_id" --expires-at "$expires" --confirm "$root" > /dev/null \
    || refuse WORKSPACE_GRANT_FAILED "himawari workspace grant $grant_id"
  python3 -I -c 'import json,sys; handle=open(sys.argv[1], "r+"); config=json.load(handle); config["runPolicy"]["coding"]["grantId"]=sys.argv[2]; handle.seek(0); handle.write(json.dumps(config, indent=2) + "\n"); handle.truncate(); handle.close()' /etc/himawari/config.json "$grant_id"
  echo "REHEARSAL_WORKSPACE_GRANT $grant_id root=$root expires=$expires"
  systemctl start himawari-prod.service
  wait_ready || refuse WORKSPACE_GRANT_FAILED "the old release did not become ready with the workspace grant"
}

create_owner_account() {
  step owner-account
  local state_root release work
  state_root="$(config_value stateRoot)"
  release="$(systemctl show -p ExecStart --value himawari-prod.service | grep -oE "$release_pattern" | head -n 1)"
  [[ -x "$release/bin/himawari" ]] || refuse OWNER_ACCOUNT_FAILED "no installed release under $release_pattern"
  systemctl stop himawari-prod.service
  work="$(runuser -u himawari-prod -- mktemp -d "$state_root/rehearsal-account-XXXXXX")"
  runuser -u himawari-prod -- python3 -I -c 'import json,os,secrets,sys; fd=os.open(sys.argv[1], os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600); os.write(fd, json.dumps({"username": "rehearsal-owner", "password": secrets.token_urlsafe(24)}).encode()); os.close(fd)' "$work/input.json"
  runuser -u himawari-prod -- env -i HOME="$state_root" PATH="/opt/himawari/node/bin:/usr/bin:/bin" LANG=C.UTF-8 \
    "$release/bin/himawari" account create --config /etc/himawari/config.json --input "$work/input.json" --output "$work/output.json" --secret-dir "$state_root/secrets" > /dev/null \
    || refuse OWNER_ACCOUNT_FAILED "himawari account create"
  rm -rf "$work"
  echo "REHEARSAL_OWNER_ACCOUNT created release=$release"
  systemctl start himawari-prod.service
  wait_ready || refuse OWNER_ACCOUNT_FAILED "the old release did not become ready after the owner account was created"
}

install_backup() {
  local installer="$1/scripts/operations/backup/install-backup.sh" metadata="$base/instance-metadata.json"
  [[ -f "$installer" ]] || { echo "REHEARSAL_BACKUP_NOT_IN_OLD_RELEASE: $installer"; return 0; }
  printf '%s\n' '{"canonicalRegionName":"ap-tokyo-1","compartmentId":"ocid1.compartment.oc1..rehearsal"}' > "$metadata"
  BACKUP_METADATA_URL="file://$metadata" bash "$installer" install --namespace rehearsal --bucket rehearsal || refuse BACKUP_INSTALL_FAILED "$installer"
  install -d -m 0700 "$backup_store"
  printf '[himawari-oci]\ntype = alias\nremote = %s\n' "$backup_store" > /etc/himawari-backup/rclone.conf
  install -d -m 0700 "$cloudflare_store"
  printf '[himawari-cloudflare]\ntype = alias\nremote = %s\n' "$cloudflare_store" > /etc/himawari-backup/rclone-cloudflare.conf
  chmod 0600 /etc/himawari-backup/rclone.conf /etc/himawari-backup/rclone-cloudflare.conf
  /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason manual || refuse BACKUP_FIRST_RUN_FAILED "the old release's backup did not run on this host"
  echo "REHEARSAL_BACKUP_INSTALLED store=$backup_store"
}

newest_migration() {
  python3 -I -c 'import sqlite3,sys; print(sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True).execute("select count(*), max(sequence) from schema_migration_ledger").fetchone())' "$1"
}

follow_catches_up() {
  local when="$1" began state_root back
  [[ -x "$follow_program" ]] || { echo "REHEARSAL_FOLLOW_NOT_IN_THIS_RELEASE when=$when"; return 0; }
  began="$(date +%s)"
  state_root="$(config_value stateRoot)"
  for _ in $(seq 1 60); do
    if python3 -I -c 'import json,sys; sys.exit(0 if (json.load(open(sys.argv[1])).get("followedAt") or 0) > float(sys.argv[2]) else 1)' /var/lib/himawari-follow/status.json "$began" 2>/dev/null; then
      back="$(mktemp -d -p "$base")"
      /usr/bin/python3 -I "$follow_program" restore --target "$back/copy" || { rm -rf "$back"; return 1; }
      [[ "$(newest_migration "$back/copy/product.sqlite")" == "$(newest_migration "$state_root/data/product.sqlite")" ]] || { rm -rf "$back"; echo "REHEARSAL_FOLLOW_COPY_DIFFERS when=$when"; return 1; }
      rm -rf "$back"
      echo "REHEARSAL_FOLLOW_RESTORED when=$when seconds=$(($(date +%s) - began))"
      return 0
    fi
    sleep 2
  done
  journalctl --no-pager -o cat -u himawari-follow.service -n 40
  echo "REHEARSAL_FOLLOW_BEHIND when=$when"
  return 1
}

backup_starts() {
  journalctl --no-pager -o short-iso "${backup_units[@]}" --since "@$1" --until "@$2" 2>/dev/null | grep -E ' Starting himawari-backup(-drill)?\.service' || true
}

require_storm_alive() {
  [[ -f "$backup_storm" ]] || return 0
  local since now
  since="$(($(date +%s) + 1))"
  while :; do
    sleep 1
    now="$(date +%s)"
    [[ -z "$(backup_starts "$since" "$now")" ]] || break
    [[ "$((now - since))" -lt "$storm_answers_within" ]] || refuse BACKUP_STORM_DEAD "the hourly backup timer did not start a new backup in $storm_answers_within seconds, so this run could not show whether backups stay away from the database"
  done
  echo "REHEARSAL_BACKUP_STORM_ALIVE"
}

mark_window() {
  local window="$1" from_pattern="$2" until_pattern="$3" line marked=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    printf '%s\n' "$line"
    if [[ "$marked" -eq 0 && "$line" =~ $from_pattern ]]; then date +%s.%N > "$window"; marked=1; fi
    if [[ "$marked" -eq 1 && "$line" =~ $until_pattern ]]; then date +%s.%N >> "$window"; marked=2; fi
  done
}

backups_during() {
  local what="$1" output="$2" window="$3" began="$4" journal code
  sleep 1
  journal="$(mktemp)"
  journalctl --no-pager -o short-unix "${backup_units[@]}" --since "@$began" > "$journal" 2>/dev/null
  python3 -I "$here/backup_window.py" "$what" "$journal" "$window" "$output"
  code=$?
  rm -f "$journal"
  return "$code"
}

[[ "$(id -u)" -eq 0 ]] || refuse NEEDS_ROOT "run as root" 77
cd / || exit 70
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift

publish() {
  local checkout="$1" commit="$2" readers="${3:-every-account}"
  if [[ ! -d "$origin" ]]; then
    mkdir -p "$base"
    chmod 0755 "$base"
    git init --quiet --bare "$origin" || refuse ORIGIN_FAILED "$origin"
    [[ "$readers" == every-account ]] || printf '%s/objects\n' "$(git -C "$checkout" rev-parse --absolute-git-dir)" > "$origin/objects/info/alternates" || refuse ORIGIN_FAILED "$origin"
  fi
  git -C "$checkout" push --quiet --force "$origin" "$commit:refs/heads/main" || refuse PUBLISH_FAILED "$commit"
  chmod -R a+rX "$origin"
}

same_content_as() {
  local checkout="$1" commit="$2" date parent parents=()
  date="$(git -C "$checkout" show -s --format=%cI "$commit")" || return 1
  for parent in $(git -C "$checkout" show -s --format=%P "$commit"); do parents+=(-p "$parent"); done
  GIT_AUTHOR_NAME=rehearsal GIT_AUTHOR_EMAIL=rehearsal@localhost GIT_AUTHOR_DATE="$date" \
    GIT_COMMITTER_NAME=rehearsal GIT_COMMITTER_EMAIL=rehearsal@localhost GIT_COMMITTER_DATE="$date" \
    git -C "$checkout" commit-tree "$commit^{tree}" "${parents[@]}" -m "The merge commit main gets for $commit"
}

running_release() {
  if [[ -L /opt/himawari/current ]]; then
    readlink -e /opt/himawari/current
  else
    grep -o -m1 -E "$release_pattern" "$unit_path"
  fi
}

deploy_as_github_does() {
  SSH_ORIGINAL_COMMAND="deploy $1 - 1" HIMAWARI_DEPLOY_REPO_URL="file://$origin" HIMAWARI_DEPLOY_LOCK_WAIT_SECONDS=0 "$entry_library/himawari-deploy-entry" 2>&1 < "$2"
}

go_back() {
  local running packet
  if [[ -L /opt/himawari/current ]]; then
    /usr/bin/python3 -I /opt/himawari/current/deploy/deploy.py go-back
    return
  fi
  running="$(running_release)"
  packet="$(find "$deploy_base/production" -mindepth 1 -maxdepth 1 -type d -name "${running##*/}-change-packet-*" | sort | tail -1)"
  [[ -d "$packet" ]] || refuse PACKET_MISSING "no packet under $deploy_base/production deployed the running release $running"
  PATH="$entry_library/shim:/usr/sbin:/usr/bin:/sbin:/bin" bash "$deploy_base/checkout/scripts/delivery-mode/rollback.sh" "$packet"
}

what_serves() {
  echo "service $(systemctl show -p MainPID --value himawari-computers.service)"
  docker ps --quiet --no-trunc --filter label=io.himawari.computer | xargs -r docker inspect --format 'computer {{.Id}} {{.State.StartedAt}}'
  iptables -S INPUT | grep ' himawari-computers-egress '
}

wait_for_line() {
  local file="$1" wanted="$2"
  for _ in $(seq 1 1200); do
    grep -qE "$wanted" "$file" && return 0
    sleep 0.25
  done
  return 1
}

spoil() {
  local how="$1" log="$2" since="$3" newest
  case "$how" in
    install)
      wait_for_line "$log" '^DEPLOY_STEP_START S1_INSTALL ' || return 1
      for _ in $(seq 1 100); do
        newest="$(find /opt/himawari/releases -mindepth 1 -maxdepth 1 -name '.unfinished-*' | head -1)"
        [[ -z "$newest" ]] || break
        sleep 0.1
      done
      [[ -n "$newest" ]] || return 1
      pkill -KILL -f '(scripts/deploy/deploy\.py deploy|scripts/delivery-mode/handoff_probe\.py run)'
      ;;
    start)
      wait_for_line "$log" '^DEPLOY_STEP_PASSED S1_INSTALL$' || return 1
      newest="$(ls -1dt /opt/himawari/releases/*/ | head -1)"
      printf '#!/bin/sh\nexit 1\n' > "${newest}bin/himawari-agent-service"
      ;;
    power)
      for _ in $(seq 1 1200); do
        if journalctl --no-pager -o cat -u himawari-prod.service --since "@$since" | grep -q '"event":"pair.retired"'; then
          pkill -KILL -f '(scripts/deploy/deploy\.py deploy|scripts/delivery-mode/handoff_probe\.py run)'
          systemctl kill --signal=KILL himawari-prod.service
          systemctl restart himawari-prod.service
          systemctl list-unit-files --no-legend --state=enabled 'himawari-*.timer' | awk '{print $1}' | xargs -r systemctl start
          return 0
        fi
        sleep 0.25
      done
      return 1
      ;;
  esac
}

leave_an_unmounted_computer() {
  local folder="$1" word="$2" inside
  inside="$(mktemp -d)"
  printf '%s\n' "$word" > "$inside/$word.txt"
  install -d -m 0700 "$folder/home"
  truncate -s 32M "$folder/disk.img"
  mkfs.ext4 -q -F -d "$inside" "$folder/disk.img" || refuse COMPUTER_DISK_FAILED "$folder"
  rm -rf "$inside"
}

everything_is_backed_up() {
  local word="$1" data_root="$2" state_root="$3" computers_root="$4" listed place problems=()
  listed="$(mktemp)"
  RCLONE_CONFIG=/etc/himawari-backup/rclone.conf RESTIC_PASSWORD_FILE=/etc/himawari-backup/restic-password \
    RESTIC_REPOSITORY="$(python3 -I -c 'import json; print(json.load(open("/etc/himawari-backup/settings.json"))["repository"])')" \
    restic ls --no-lock --tag manual latest > "$listed" || refuse BACKUP_LIST_FAILED "$backup_store"
  for place in "$state_root/added-later" "$data_root/workspace/files" "$state_root/data/device-uploads" "$computers_root/computers/rehearsal" "$computers_root/computers/rehearsal-disk/home"; do
    grep -qxF "$place/$word.txt" "$listed" || problems+=("missing:$place")
  done
  for place in "$data_root/rehearsal-evidence" "$computers_root/computers/rehearsal-disk/disk.img" "$state_root/data/product.sqlite"; do
    grep -qxF "$place" "$listed" && problems+=("should-be-left-out:$place")
  done
  mountpoint -q "$computers_root/computers/rehearsal-disk/home" && problems+=(disk-left-mounted)
  rm -f "$listed"
  echo "REHEARSAL_EVERYTHING_BACKED_UP problems=${problems[*]:-none}"
  [[ "${#problems[@]}" -eq 0 ]]
}

backup_contents() {
  find "$backup_store" "$cloudflare_store/himawari-backup-follow" -type f -size +0 -exec sha256sum {} + 2>/dev/null | sort || true
}

install_embedding_artifact() {
  local checkout="$1" commit="$2" state_root="$3"
  local instance model sha cache
  instance="$(git -C "$checkout" show "$commit:scripts/delivery-mode/instances/andy-production.json")"
  model="$(printf '%s' "$instance" | python3 -I -c 'import json,sys; e=json.load(sys.stdin).get("configTargets",{}).get("embedding") or {}; print(e.get("model","") if e.get("provider")=="local-onnx" else "")')"
  [[ -n "$model" ]] || { echo "REHEARSAL_EMBEDDING_NOT_LOCAL"; return 0; }
  sha="$(printf '%s' "$instance" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["configTargets"]["embedding"]["artifactSha256"])')"
  cache="${HIMAWARI_REHEARSAL_MODEL_CACHE:-$base/model-cache}"
  if [[ ! -f "$cache/models/$model/$sha/manifest.json" ]]; then
    local tools="$base/embedding-tools"
    python3 -m venv "$tools" || refuse EMBEDDING_TOOLS_FAILED "python3 -m venv"
    local versions
    versions="$(python3 -I -c 'import ast,sys; tree=ast.parse(open(sys.argv[1]).read()); print(" ".join(k+"=="+v for node in ast.walk(tree) if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "TOOLS" for k, v in ast.literal_eval(node.value).items()))' "$checkout/scripts/embedding-models/build-artifact.py")"
    "$tools/bin/pip" install --quiet $versions || refuse EMBEDDING_TOOLS_FAILED "$versions"
    rm -rf "$cache/models/$model"
    "$tools/bin/python" "$checkout/scripts/embedding-models/build-artifact.py" --model "$model" --output-root "$cache" || refuse EMBEDDING_BUILD_FAILED "$model"
    [[ -f "$cache/models/$model/$sha/manifest.json" ]] || refuse EMBEDDING_DIGEST_DIFFERS "built $(ls "$cache/models/$model"), production expects $sha"
  fi
  install -d -m 0755 -o himawari-prod -g himawari-prod "$state_root/models" "$state_root/models/$model"
  rm -rf "$state_root/models/$model/$sha"
  cp -R "$cache/models/$model/$sha" "$state_root/models/$model/$sha"
  chown -R himawari-prod:himawari-prod "$state_root/models/$model/$sha"
  echo "REHEARSAL_EMBEDDING $model $sha"
}

prepare_computers_meanwhile() {
  local program="$1/scripts/operations/computers/install-computers.sh" started
  for _ in $(seq 1 600); do
    [[ -x /opt/himawari/node/bin/node ]] && getent group himawari-prod > /dev/null && break
    sleep 0.5
  done
  started=$SECONDS
  if bash "$program" prepare "${computer_images[@]}" > "$base/computers-prepare.log" 2>&1; then
    echo "REHEARSAL_COMPUTERS_PREPARED $((SECONDS - started))s"
  else
    echo "REHEARSAL_COMPUTERS_PREPARE_FAILED: the computers step below builds the images again and stops here if that fails too"
    tail -n 20 "$base/computers-prepare.log"
  fi
}

leave_checkouts_of_the_last_deploy() {
  local built="$1" checkout="$deploy_base/checkout" builder="$2" marker=.ci-output/installed-package-lock.sha256 installed=() copying=() copy
  if [[ ! -d "$built/node_modules" || ! -f "$built/$marker" ]]; then
    echo "REHEARSAL_OLD_CHECKOUT_COLD: the old release does not record what it installed in $built, so the deploy installs the dependencies itself"
    return 0
  fi
  rm -rf "$checkout"
  install -d -m 0755 "$deploy_base"
  git clone --quiet --no-checkout "file://$origin" "$checkout" || refuse CHECKOUT_FAILED "$origin"
  mkdir -p "$checkout/.ci-output"
  mapfile -t installed < <(cd "$built" && find . -name node_modules -type d -prune)
  for copy in "${installed[@]}"; do mkdir -p "$checkout/${copy%/*}"; done
  (for copy in "${installed[@]}"; do cp -a --no-preserve=ownership "$built/$copy" "$checkout/${copy%/*}/" || exit 1; done) &
  copying+=($!)
  (cd "$built" && cp -a --parents "${installed[@]}" "$builder/") &
  copying+=($!)
  for copy in "${copying[@]}"; do wait "$copy" || refuse CHECKOUT_FAILED "${installed[*]}"; done
  cp "$built/$marker" "$checkout/$marker" || refuse CHECKOUT_FAILED "$checkout/$marker"
  install -d -m 0755 -o himawari-build -g himawari-build "$builder/.ci-output"
  install -m 0644 -o himawari-build -g himawari-build "$built/$marker" "$builder/$marker" || refuse CHECKOUT_FAILED "$builder/$marker"
  echo "REHEARSAL_OLD_CHECKOUT $checkout and $builder have the dependencies of the old release, as production does after every deploy"
}

leave_check_computer_on_deleted_release() {
  local check="$1" release="$2"
  [[ -f "$check" ]] || { echo "REHEARSAL_OLD_CHECK_ABSENT: this release has no computer check to leave a check computer behind"; return 0; }
  local gone="${release%-*}-rehearsalgone"
  rm -rf "$gone"
  cp -a "$release" "$gone"
  /opt/himawari/node/bin/node --no-global-search-paths "$check" /etc/himawari/config.json "$gone/lib/himawari-agent" || refuse OLD_CHECK_FAILED "the old release's own computer check failed before the rehearsal deployed anything"
  rm -rf "$gone"
  echo "REHEARSAL_OLD_STATE check computers mount $gone, which is now deleted"
}

case "$mode" in
  host)
    [[ "$#" -eq 2 || "$#" -eq 3 ]] || usage
    old="$1"
    checkout="$(cd "$2" && pwd)"
    old_package="${3:-}"
    [[ -z "$old_package" ]] || old_package="$(realpath -e "$old_package")" || refuse PACKAGE_MISSING "$3"
    old="$(git -C "$checkout" rev-parse --verify "$old^{commit}")" || refuse COMMIT_UNKNOWN "$1"
    computer_images=()
    if [[ -n "$old_package" ]] && tar -tf "$old_package" computer-images.json > /dev/null 2>&1; then
      mkdir -p "$base"
      tar -xf "$old_package" -C "$base" computer-images.json || refuse IMAGE_LIST_UNREADABLE "$old_package"
      computer_images=(--images "$base/computer-images.json")
    fi
    git config --system --replace-all safe.directory '*'
    step publish
    scripts="$base/old-scripts"
    if [[ -n "$old_package" ]]; then
      publish "$checkout" "$old" root-only
      step scripts
      rm -rf "$scripts"
      git clone --quiet --shared --no-checkout "$origin" "$scripts" && git -C "$scripts" checkout --quiet --detach "$old" || refuse OLD_CHECKOUT_FAILED "$old"
      installed_from="$scripts"
    else
      publish "$checkout" "$old"
      step scripts
      rm -rf "$scripts"
      mkdir -p "$scripts"
      git -C "$checkout" archive "$old" scripts packages | tar -x -C "$scripts" || refuse ARCHIVE_FAILED "$old"
      installed_from=/home/himawari-build/src
    fi
    step seed
    seed="$base/seed"
    rm -rf "$seed"
    python3 -I "$here/make-seed.py" "$scripts/scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json" "$scripts/scripts/delivery-mode/instances/andy-production.json" "$seed" "$scripts/scripts/delivery-mode/make-packet.py" || refuse SEED_FAILED "$seed"
    step magpie-catalog
    systemctl stop himawari-rehearsal-magpie.service 2>/dev/null || true
    install -m 0644 "$here/magpie-catalog.py" "$base/magpie-catalog.py"
    magpie_port="$(python3 -I -c 'import json,sys,urllib.parse; print(next(urllib.parse.urlsplit(d["baseUrl"]).port for d in json.load(open(sys.argv[1]))["modelDescriptors"] if d.get("provider") == "magpie"))' "$seed/etc/himawari/config.json")" || refuse MAGPIE_CATALOG_FAILED "no Magpie model in the seed"
    systemd-run --unit=himawari-rehearsal-magpie python3 -I "$base/magpie-catalog.py" "$seed/etc/himawari/config.json" "$magpie_port" > /dev/null || refuse MAGPIE_CATALOG_FAILED "systemd-run"
    step first-install
    if command -v setfacl > /dev/null; then setfacl --remove-all --remove-default /opt; fi
    chmod 755 /opt
    stat -c 'REHEARSAL_PATH %n %U:%G %a' / /opt /opt/himawari 2>/dev/null
    install_log="$base/first-install.log"
    if [[ -n "$old_package" ]]; then
      prepare_computers_meanwhile "$installed_from" &
      preparing=$!
      install=(--package "$old_package" "$seed")
    else
      install=("$old" "$seed")
    fi
    HIMAWARI_REPO_URL="file://$origin" bash "$scripts/scripts/install/first-install.sh" "${install[@]}" 2>&1 | tee "$install_log"
    if [[ "${PIPESTATUS[0]}" -ne 0 ]]; then
      find /opt/himawari/node -maxdepth 2 \( ! -user root -o ! -group root -o -perm /022 \) ! -type l -printf 'REHEARSAL_NOT_ROOT_ONLY %u:%g %m %p\n' 2>/dev/null | head -n 20
      if grep -q '^FIRST_INSTALL_HEALTH_FAILED' "$install_log" && grep -q '"code":"IDENTITY_LOGIN_REJECTED"' "$install_log"; then
        create_owner_account
      else
        refuse FIRST_INSTALL_FAILED "$old"
      fi
    fi
    grant_existing_workspace "$checkout"
    if [[ -z "$old_package" ]]; then
      prepare_computers_meanwhile "$installed_from" &
      preparing=$!
      step host-tools
      bash "$scripts/scripts/install/prepare-host-tools.sh" "$old" || refuse HOST_TOOLS_FAILED "$old"
    fi
    step backup
    install_backup "$scripts"
    step embedding
    state_root="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["stateRoot"])' /etc/himawari/config.json)"
    install_embedding_artifact "$checkout" "$old" "$state_root"
    step deploy-entry
    rm -rf "$entry_library"
    mkdir -p "$entry_library"
    cp -R "$scripts/scripts/install/deploy-entry/." "$entry_library/"
    chown -R root:root "$entry_library"
    chmod -R u=rwX,go=rX "$entry_library"
    step last-checkout
    if [[ -z "$old_package" ]]; then
      leave_checkouts_of_the_last_deploy "$installed_from" /home/himawari-build/packet-builder/source
    else
      rm -rf "$deploy_base/checkout"
      install -d -m 0755 "$deploy_base"
      git clone --quiet --shared --no-checkout "$origin" "$deploy_base/checkout" || refuse CHECKOUT_FAILED "$origin"
    fi
    step computers
    wait "$preparing"
    release="$(running_release)" || refuse RELEASE_UNREADABLE "$unit_path"
    bash "$installed_from/scripts/operations/computers/install-computers.sh" ensure --release "$release" "${computer_images[@]}" || refuse COMPUTERS_FAILED "$release"
    step old-state
    leave_check_computer_on_deleted_release "$installed_from/scripts/delivery-mode/packet-template/acceptance/S6-computer-check.mjs" "$release"
    echo "REHEARSAL_HOST_READY commit=$old release=$release"
    ;;
  deploy)
    [[ "$#" -eq 2 || "$#" -eq 3 ]] || usage
    checkout="$(cd "$2" && pwd)"
    commit="$(git -C "$checkout" rev-parse --verify "$1^{commit}")" || refuse COMMIT_UNKNOWN "$1"
    package=/dev/null
    if [[ "$#" -eq 3 ]]; then
      package="$(realpath -e "$3")" || refuse PACKAGE_MISSING "$3"
      commit="$(same_content_as "$checkout" "$commit")" || refuse RELEASE_COMMIT_FAILED "$1"
    fi
    step "deploy $commit"
    publish "$checkout" "$commit"
    before="$(running_release)"
    require_storm_alive
    marks="$(mktemp -d)"
    began="$(date +%s)"
    : > "$marks/window"
    deploy_as_github_does "$commit" "$package" | mark_window "$marks/window" '^DEPLOY_STEP_START (S2_STOP|S7_HANDOVER) ' '^DEPLOY_RESULT '
    code="${PIPESTATUS[0]}"
    backups_during DEPLOY - "$marks/window" "$began" || { [[ "$code" -ne 0 ]] || code=86; }
    rm -rf "$marks"
    after="$(running_release)"
    [[ "$code" -ne 0 ]] || follow_catches_up deploy || code=87
    for container in $(docker ps --all --quiet 2>/dev/null); do
      docker inspect --format 'REHEARSAL_COMPUTER {{.Name}} {{.State.Status}} exit={{.State.ExitCode}} out_of_memory={{.State.OOMKilled}} {{range .Mounts}}{{.Source}} {{end}}' "$container" 2>/dev/null
    done
    echo "REHEARSAL_DEPLOY_RESULT {\"commit\":\"$commit\",\"exit\":$code,\"before\":\"$before\",\"after\":\"$after\"}"
    exit "$code"
    ;;
  break)
    [[ "$#" -eq 4 && "$1" =~ ^(install|start|power)$ ]] || usage
    how="$1"
    checkout="$(cd "$3" && pwd)"
    package="$(realpath -e "$4")" || refuse PACKAGE_MISSING "$4"
    commit="$(same_content_as "$checkout" "$2")" || refuse RELEASE_COMMIT_FAILED "$2"
    step "break $how"
    publish "$checkout" "$commit"
    before="$(running_release)"
    log="$(mktemp)"
    spoil "$how" "$log" "$(date +%s)" &
    spoiling=$!
    deploy_as_github_does "$commit" "$package" | tee "$log"
    code="${PIPESTATUS[0]}"
    spoiled=yes
    wait "$spoiling" || spoiled=no
    rm -f "$log"
    ready=yes
    wait_ready || ready=no
    after="$(running_release)"
    echo "REHEARSAL_BREAK_RESULT {\"how\":\"$how\",\"spoiled\":\"$spoiled\",\"exit\":$code,\"before\":\"$before\",\"after\":\"$after\",\"ready\":\"$ready\"}"
    [[ "$spoiled" == yes && "$code" -ne 0 && "$ready" == yes && "$after" == "$before" ]]
    ;;
  rollback)
    [[ "$#" -eq 0 ]] || usage
    step rollback
    before="$(running_release)"
    require_storm_alive
    marks="$(mktemp -d)"
    began="$(date +%s)"
    : > "$marks/window"
    go_back 2>&1 | mark_window "$marks/window" '^ROLLBACK_REMOTE_RESULT ' '^ROLLBACK_(PASSED|FALLBACK_START)' | tee "$marks/output"
    code="${PIPESTATUS[0]}"
    backups_during ROLLBACK "$marks/output" "$marks/window" "$began" || { [[ "$code" -ne 0 ]] || code=86; }
    rm -rf "$marks"
    after="$(running_release)"
    ready=no
    for _ in $(seq 1 24); do
      if systemctl is-active --quiet himawari-prod.service && [[ "$(ready_status)" == 200 ]]; then
        ready=yes
        break
      fi
      sleep 5
    done
    [[ "$code" -ne 0 ]] || follow_catches_up rollback || code=87
    echo "REHEARSAL_ROLLBACK_RESULT {\"exit\":$code,\"before\":\"$before\",\"after\":\"$after\",\"ready\":\"$ready\"}"
    [[ "$code" -eq 0 && "$ready" == yes ]]
    ;;
  beside)
    [[ "$#" -eq 1 ]] || usage
    checkout="$(cd "$1" && pwd)"
    step beside
    before="$(what_serves)"
    /opt/himawari/node/bin/node "$checkout/scripts/delivery-mode/rehearsal/page-stays-open.mjs" "$(readlink -e /etc/himawari/config.json)" \
      /run/himawari-computers/computers.sock /var/lib/himawari-deploy/browser-walk/last.json \
      "$checkout/scripts/operations/browser-walk-beside.sh" now --release "$(running_release)"
    code=$?
    after="$(what_serves)"
    left="$(docker ps --all --quiet --filter volume=/var/lib/himawari-computers-beside | wc -l)"
    untouched=yes
    grep -vxFf <(printf '%s\n' "$after") <(printf '%s\n' "$before") && untouched=no
    { [[ "$left" -eq 0 && ! -e /var/lib/himawari-computers-beside ]] && ! iptables -S INPUT | grep himawari-computers-beside; } || left=some
    journalctl --no-pager -o cat -u himawari-computers-beside.service -n 20
    echo "REHEARSAL_BESIDE_RESULT {\"exit\":$code,\"untouched\":\"$untouched\",\"left\":\"$left\"}"
    [[ "$code" -eq 0 && "$untouched" == yes && "$left" == 0 ]]
    ;;
  restore)
    [[ "$#" -eq 1 ]] || usage
    checkout="$(cd "$1" && pwd)"
    state_root="$(config_value stateRoot)"
    step restore-prepare
    bash "$checkout/scripts/operations/backup/install-backup.sh" refresh || refuse BACKUP_REFRESH_FAILED "$checkout"
    speaker="$base/speaker"
    rm -rf "$speaker"
    cp -R /usr/local/lib/himawari-restore "$speaker"
    install -D -m 0644 "$here/leave-something-to-read.mjs" "$speaker/scripts/delivery-mode/rehearsal/leave-something-to-read.mjs"
    chmod -R a+rX "$speaker"
    said="$(runuser -u himawari-prod -- env -i HOME="$state_root" PATH="/opt/himawari/node/bin:/usr/bin:/bin" LANG=C.UTF-8 \
      node "$speaker/scripts/delivery-mode/rehearsal/leave-something-to-read.mjs" "$(running_release)" "$(readlink -e /etc/himawari/config.json)")" || refuse NOTHING_SAID "$checkout"
    leave_an_unmounted_computer /var/lib/himawari-computers/computers/rehearsal-restore rehearsal-restore
    flock /var/lib/himawari-backup/backup.lock rm -rf "$cloudflare_store/himawari-backup-locked"
    /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason hourly --wait-seconds 600 || refuse BACKUP_FAILED "the backup before restoring"
    follow_catches_up before-restore || refuse FOLLOW_BEHIND "the copy that follows the database"
    step restore
    began="$(date +%s)"
    systemctl start himawari-restore-drill.service
    code=$?
    journalctl --sync
    journalctl --no-pager -o cat -u himawari-restore-drill.service --since "@$began"
    journalctl --no-pager -o cat -u himawari-restore-drill.service --since "@$began" | python3 -I "$here/restored.py" "$said" || code=88
    [[ "$(ready_status)" == 200 ]] || code=89
    rm -rf /var/lib/himawari-computers/computers/rehearsal-restore
    echo "REHEARSAL_RESTORE_RESULT exit=$code"
    [[ "$code" -eq 0 ]]
    ;;
  erase-account)
    [[ "$#" -eq 1 ]] || usage
    checkout="$(cd "$1" && pwd)"
    state_root="$(config_value stateRoot)"
    data_root="$(dirname "$state_root")"
    computers_root=/var/lib/himawari-computers
    erase_root=/var/lib/himawari-account-erase
    word="rehearsal-$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    step erase-account-prepare
    bash "$checkout/scripts/operations/backup/install-backup.sh" refresh || refuse BACKUP_REFRESH_FAILED "$checkout"
    bash "$checkout/scripts/operations/account/install-account-erase.sh" install || refuse ACCOUNT_ERASE_INSTALL_FAILED "$checkout"
    for place in "$state_root/data/device-uploads" "$state_root/added-later" "$data_root/workspace/files" "$data_root/rehearsal-evidence" "$computers_root/computers/rehearsal"; do
      mkdir -p "$place"
      printf '%s\n' "$word" > "$place/$word.txt"
    done
    chown -R himawari-prod:himawari-prod "$state_root/data/device-uploads" "$state_root/added-later" "$data_root/workspace/files" "$data_root/rehearsal-evidence"
    leave_an_unmounted_computer "$computers_root/computers/rehearsal-disk" "$word"
    /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason manual --wait-seconds 600 || refuse BACKUP_FAILED "the backup before erasing"
    everything_is_backed_up "$word" "$data_root" "$state_root" "$computers_root" || refuse BACKUP_LEFT_SOMETHING_OUT "see REHEARSAL_EVERYTHING_BACKED_UP"
    before_files="$(mktemp)"
    backup_contents > "$before_files"
    [[ -s "$before_files" ]] || refuse BACKUP_EMPTY "$backup_store"
    grep -rlF "$word" "$data_root" "$computers_root" | grep -q . || refuse ERASE_NOTHING_TO_FIND "$word"
    old_containers="$(docker ps --all --quiet --no-trunc --filter label=io.himawari.computer)"
    old_key="$(sha256sum "$state_root/secrets/payload-key.v1" | cut -d' ' -f1)"
    old_password="$(sha256sum /etc/himawari-backup/restic-password | cut -d' ' -f1)"
    asked="$(date -u -d '-8 days' +%Y-%m-%dT%H:%M:%S.000Z)"
    due="$(date -u -d '-1 day' +%Y-%m-%dT%H:%M:%S.000Z)"
    install -d -m 0700 "$erase_root"
    printf '{"requestedAt":"%s","firstSeenAt":"%s"}\n' "$asked" "$asked" > "$erase_root/progress.json"
    step erase-account
    began="$(date +%s)"
    printf '{"format":1,"closing":{"requestedAt":"%s","eraseAt":"%s","erasingSince":"%s","appsDisconnectedAt":"%s"},"erasedAt":null}\n' "$asked" "$due" "$due" "$due" > "$state_root/account-deletion.json.rehearsal"
    chown himawari-prod:himawari-prod "$state_root/account-deletion.json.rehearsal"
    chmod 0600 "$state_root/account-deletion.json.rehearsal"
    mv -T "$state_root/account-deletion.json.rehearsal" "$state_root/account-deletion.json"
    finished=no
    for _ in $(seq 1 60); do
      systemctl start himawari-account-erase.service || true
      if journalctl --no-pager -u himawari-account-erase.service --since "@$began" | grep -q 'ACCOUNT_ERASE_DONE'; then finished=yes; break; fi
      sleep 10
    done
    journalctl --no-pager -o cat -u himawari-account-erase.service --since "@$began"
    problems=()
    [[ "$finished" == yes ]] || problems+=(not-finished)
    grep -rlF "$word" "$data_root" "$computers_root" "$erase_root" /var/lib/himawari-backup /var/lib/himawari-follow 2>/dev/null | head -n 20 | grep . && problems+=(word-left-in-files)
    find "$data_root" "$computers_root" -name "*$word*" 2>/dev/null | head -n 20 | grep . && problems+=(word-left-in-names)
    after_files="$(mktemp)"
    backup_contents > "$after_files"
    comm -12 "$before_files" "$after_files" | head -n 20 | grep . && problems+=(old-backup-left)
    for container in $old_containers; do docker inspect "$container" > /dev/null 2>&1 && problems+=("computer-left"); done
    [[ "$(sha256sum "$state_root/secrets/payload-key.v1" | cut -d' ' -f1)" != "$old_key" ]] || problems+=(old-key-left)
    [[ "$(sha256sum /etc/himawari-backup/restic-password | cut -d' ' -f1)" != "$old_password" ]] || problems+=(old-backup-password-left)
    python3 -I -c 'import json,sys; record=json.load(open(sys.argv[1])); sys.exit(0 if record["closing"] is None and record["erasedAt"] else 1)' "$state_root/account-deletion.json" || problems+=(not-recorded)
    wait_ready || problems+=(service-not-ready)
    /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason manual --wait-seconds 600 || problems+=(new-backup-failed)
    follow_catches_up erase-account || problems+=(follow-behind)
    rm -f "$before_files" "$after_files"
    echo "REHEARSAL_ERASE_RESULT finished=$finished problems=${problems[*]:-none}"
    [[ "${#problems[@]}" -eq 0 ]]
    ;;
  backup-storm)
    [[ "$#" -eq 0 ]] || usage
    if [[ ! -f /etc/himawari-backup/settings.json ]]; then
      echo "REHEARSAL_BACKUP_STORM_SKIPPED: no off-site backup is installed on this host"
      exit 0
    fi
    install -d -m 0755 "$(dirname "$backup_storm")"
    printf '[Timer]\nOnCalendar=\nPersistent=false\nRandomizedDelaySec=0\nAccuracySec=1s\nOnActiveSec=1s\nOnUnitInactiveSec=2s\n' > "$backup_storm"
    systemctl daemon-reload
    systemctl restart himawari-backup.timer
    echo "REHEARSAL_BACKUP_STORM the hourly backup now starts 2 seconds after the last one ended"
    ;;
  status)
    systemctl status --no-pager himawari-prod.service himawari-computers.service || true
    running_release || true
    ;;
  *)
    usage
    ;;
esac
