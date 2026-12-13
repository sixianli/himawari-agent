#!/bin/bash
set -uo pipefail
umask 022

usage() {
  cat >&2 <<'TEXT'
usage: rehearse.sh host <old commit> <checkout>
       rehearse.sh deploy <commit> <checkout>
       rehearse.sh rollback
       rehearse.sh status
Run as root on a throwaway arm64 machine. host installs <old commit> the way a new production machine is set up;
deploy sends <commit> through the same forced command GitHub uses for production; rollback restores the release
that ran before the last deploy.
TEXT
  exit 64
}

here="$(cd "$(dirname "$0")" && pwd)"
base="${HIMAWARI_REHEARSAL_ROOT:-/var/lib/himawari-rehearsal}"
origin="$base/origin.git"
entry_library=/usr/local/lib/himawari-deploy
deploy_base=/var/lib/himawari-deploy
unit_path=/etc/systemd/system/himawari-prod.service
release_pattern='/opt/himawari/releases/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}'

refuse() {
  echo "REHEARSAL_REFUSED $1: $2" >&2
  exit "${3:-2}"
}
step() { echo "REHEARSAL_STEP $1 $(date -u +%Y-%m-%dT%H:%M:%SZ)"; }

config_value() {
  python3 -I -c 'import json,sys; value=json.load(open(sys.argv[1])); [value := value[key] for key in sys.argv[2:]]; print(value)' /etc/himawari/config.json "$@"
}

wait_ready() {
  local origin host port code attempt
  origin="$(config_value publicOrigin)"
  host="${origin#*://}"
  host="${host%%/*}"
  port="$(config_value http listenPort)"
  for attempt in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $host" "http://127.0.0.1:$port/health/ready" || true)"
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

[[ "$(id -u)" -eq 0 ]] || refuse NEEDS_ROOT "run as root" 77
cd / || exit 70
[[ "$#" -ge 1 ]] || usage
mode="$1"
shift

publish() {
  local checkout="$1" commit="$2"
  if [[ ! -d "$origin" ]]; then
    mkdir -p "$base"
    chmod 0755 "$base"
    git init --quiet --bare "$origin" || refuse ORIGIN_FAILED "$origin"
  fi
  git -C "$checkout" push --quiet --force "$origin" "$commit:refs/heads/main" || refuse PUBLISH_FAILED "$commit"
  chmod -R a+rX "$origin"
}

running_release() {
  grep -o -m1 -E "$release_pattern" "$unit_path"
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
    [[ "$#" -eq 2 ]] || usage
    old="$1"
    checkout="$(cd "$2" && pwd)"
    old="$(git -C "$checkout" rev-parse --verify "$old^{commit}")" || refuse COMMIT_UNKNOWN "$1"
    git config --system --replace-all safe.directory '*'
    step publish
    publish "$checkout" "$old"
    step scripts
    scripts="$base/old-scripts"
    rm -rf "$scripts"
    mkdir -p "$scripts"
    git -C "$checkout" archive "$old" scripts | tar -x -C "$scripts" || refuse ARCHIVE_FAILED "$old"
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
    HIMAWARI_REPO_URL="file://$origin" bash "$scripts/scripts/install/first-install.sh" "$old" "$seed" 2>&1 | tee "$install_log"
    if [[ "${PIPESTATUS[0]}" -ne 0 ]]; then
      find /opt/himawari/node -maxdepth 2 \( ! -user root -o ! -group root -o -perm /022 \) ! -type l -printf 'REHEARSAL_NOT_ROOT_ONLY %u:%g %m %p\n' 2>/dev/null | head -n 20
      if grep -q '^FIRST_INSTALL_HEALTH_FAILED' "$install_log" && grep -q '"code":"IDENTITY_LOGIN_REJECTED"' "$install_log"; then
        create_owner_account
      else
        refuse FIRST_INSTALL_FAILED "$old"
      fi
    fi
    grant_existing_workspace "$checkout"
    step host-tools
    bash "$scripts/scripts/install/prepare-host-tools.sh" "$old" || refuse HOST_TOOLS_FAILED "$old"
    step embedding
    state_root="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["stateRoot"])' /etc/himawari/config.json)"
    install_embedding_artifact "$checkout" "$old" "$state_root"
    step deploy-entry
    rm -rf "$entry_library"
    mkdir -p "$entry_library"
    cp -R "$scripts/scripts/install/deploy-entry/." "$entry_library/"
    chown -R root:root "$entry_library"
    chmod -R u=rwX,go=rX "$entry_library"
    step computers
    release="$(running_release)" || refuse RELEASE_UNREADABLE "$unit_path"
    bash /home/himawari-build/src/scripts/operations/computers/install-computers.sh ensure --release "$release" || refuse COMPUTERS_FAILED "$release"
    step old-state
    leave_check_computer_on_deleted_release /home/himawari-build/src/scripts/delivery-mode/packet-template/acceptance/S6-computer-check.mjs "$release"
    echo "REHEARSAL_HOST_READY commit=$old release=$release"
    ;;
  deploy)
    [[ "$#" -eq 2 ]] || usage
    checkout="$(cd "$2" && pwd)"
    commit="$(git -C "$checkout" rev-parse --verify "$1^{commit}")" || refuse COMMIT_UNKNOWN "$1"
    step "deploy $commit"
    publish "$checkout" "$commit"
    before="$(running_release)"
    SSH_ORIGINAL_COMMAND="deploy $commit - 1" HIMAWARI_DEPLOY_REPO_URL="file://$origin" HIMAWARI_DEPLOY_LOCK_WAIT_SECONDS=0 "$entry_library/himawari-deploy-entry"
    code=$?
    after="$(running_release)"
    for container in $(docker ps --all --quiet 2>/dev/null); do
      docker inspect --format 'REHEARSAL_COMPUTER {{.Name}} {{.State.Status}} {{range .Mounts}}{{.Source}} {{end}}' "$container" 2>/dev/null
    done
    echo "REHEARSAL_DEPLOY_RESULT {\"commit\":\"$commit\",\"exit\":$code,\"before\":\"$before\",\"after\":\"$after\"}"
    exit "$code"
    ;;
  rollback)
    [[ "$#" -eq 0 ]] || usage
    running="$(running_release)"
    packet="$(find "$deploy_base/production" -mindepth 1 -maxdepth 1 -type d -name "${running##*/}-change-packet-*" | sort | tail -1)"
    [[ -d "$packet" ]] || refuse PACKET_MISSING "no packet under $deploy_base/production deployed the running release $running"
    step "rollback $packet"
    before="$(running_release)"
    PATH="$entry_library/shim:/usr/sbin:/usr/bin:/sbin:/bin" bash "$deploy_base/checkout/scripts/delivery-mode/rollback.sh" "$packet"
    code=$?
    after="$(running_release)"
    port="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["http"]["listenPort"])' /etc/himawari/config.json)"
    ready=no
    for _ in $(seq 1 24); do
      if systemctl is-active --quiet himawari-prod.service && curl -fsS -o /dev/null --max-time 5 "http://127.0.0.1:$port/health/ready"; then
        ready=yes
        break
      fi
      sleep 5
    done
    echo "REHEARSAL_ROLLBACK_RESULT {\"exit\":$code,\"before\":\"$before\",\"after\":\"$after\",\"ready\":\"$ready\"}"
    [[ "$code" -eq 0 && "$ready" == yes ]]
    ;;
  status)
    systemctl status --no-pager himawari-prod.service himawari-computers.service || true
    running_release || true
    ;;
  *)
    usage
    ;;
esac
