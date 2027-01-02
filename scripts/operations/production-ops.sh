#!/bin/bash
set -uo pipefail
umask 077

action="${1:-}"
unit="${HIMAWARI_OPS_UNIT:-himawari-prod.service}"
side_units="${HIMAWARI_OPS_SIDE_UNITS:-magpie.service}"
node_bin="${HIMAWARI_OPS_NODE:-/opt/himawari/node/bin/node}"
database="${HIMAWARI_OPS_DATABASE:-/var/lib/himawari/state/data/product.sqlite}"
config="${HIMAWARI_OPS_CONFIG:-/etc/himawari/config.json}"
config_directory="$(dirname "$config")"
config="$(readlink -e "$config" || printf '%s' "$config")"
public_key="${HIMAWARI_OPS_PUBLIC_KEY:-}"
lock_file="${HIMAWARI_OPS_LOCK:-}"
systemctl_bin="${HIMAWARI_OPS_SYSTEMCTL:-systemctl}"
journalctl_bin="${HIMAWARI_OPS_JOURNALCTL:-journalctl}"
curl_bin="${HIMAWARI_OPS_CURL:-curl}"
ping_bin="${HIMAWARI_OPS_PING:-ping}"
window="${HIMAWARI_OPS_WINDOW:-3 hours ago}"
start_wait="${HIMAWARI_OPS_START_WAIT:-120}"
computers_unit="${HIMAWARI_OPS_COMPUTERS_UNIT:-himawari-computers.service}"
computers_config="${HIMAWARI_OPS_COMPUTERS_CONFIG:-/etc/himawari-computers/config.json}"
computers_socket="${HIMAWARI_OPS_COMPUTERS_SOCKET:-/run/himawari-computers/computers.sock}"
docker_bin="${HIMAWARI_OPS_DOCKER:-docker}"
runsc_bin="${HIMAWARI_OPS_RUNSC:-/usr/local/bin/runsc}"
probe_deadline_ms="${HIMAWARI_OPS_PROBE_DEADLINE_MS:-240000}"
mirror="${HIMAWARI_OPS_MIRROR:-/var/lib/himawari-deploy/ops-mirror.git}"
instance="${HIMAWARI_OPS_INSTANCE:-andy-production}"
state_root="${HIMAWARI_OPS_STATE_ROOT:-/var/lib/himawari}"
install_root="${HIMAWARI_OPS_INSTALL_ROOT:-/opt/himawari}"
service_account="${HIMAWARI_OPS_SERVICE_ACCOUNT:-himawari-prod}"
cgroup_root="${HIMAWARI_OPS_CGROUP_ROOT:-/sys/fs/cgroup}"
backup_bin="${HIMAWARI_OPS_BACKUP:-/usr/local/sbin/himawari-backup}"
follow_bin="${HIMAWARI_OPS_FOLLOW:-/usr/local/sbin/himawari-follow}"
backup_settings="${HIMAWARI_OPS_BACKUP_SETTINGS:-/etc/himawari-backup/settings.json}"
python_bin="${HIMAWARI_OPS_PYTHON:-/usr/bin/python3}"
systemd_run_bin="${HIMAWARI_OPS_SYSTEMD_RUN:-/usr/bin/systemd-run}"
sample_pad_seconds="${HIMAWARI_OPS_SAMPLE_PAD_SECONDS:-15}"
unit_path="${HIMAWARI_OPS_UNIT_PATH:-/etc/systemd/system/himawari-prod.service}"
runuser_bin="${HIMAWARI_OPS_RUNUSER:-runuser}"
chown_bin="${HIMAWARI_OPS_CHOWN:-chown}"
stress_bin="${HIMAWARI_OPS_STRESS_NG:-/usr/bin/stress-ng}"
systemd_dir="${HIMAWARI_OPS_SYSTEMD_DIR:-/etc/systemd/system}"
keepalive_load="${HIMAWARI_OPS_KEEPALIVE_LOAD:-28}"
keepalive_settle="${HIMAWARI_OPS_KEEPALIVE_SETTLE:-60}"
keepalive_sample="${HIMAWARI_OPS_KEEPALIVE_SAMPLE:-30}"
release_history_dir="${HIMAWARI_OPS_RELEASE_HISTORY:-$state_root/state/releases}"
release_history_days="${HIMAWARI_OPS_RELEASE_HISTORY_DAYS:-40}"
release_record_limit="${HIMAWARI_OPS_RELEASE_RECORD_LIMIT:-4096}"
eval_record_key="${HIMAWARI_OPS_EVAL_RECORD_KEY:-/etc/himawari-eval-record/key.pem}"
eval_rounds="${HIMAWARI_OPS_EVAL_ROUNDS:-$state_root/state/evals/rounds.jsonl}"
recall_use="${HIMAWARI_OPS_RECALL_USE:-$state_root/state/evals/recall-use.jsonl}"
eval_record_limit="${HIMAWARI_OPS_EVAL_RECORD_LIMIT:-8388608}"
app_symbols_dir="${HIMAWARI_OPS_APP_SYMBOLS:-$state_root/state/app-symbols}"
app_symbols_limit="${HIMAWARI_OPS_APP_SYMBOLS_LIMIT:-67108864}"
app_symbols_keep="${HIMAWARI_OPS_APP_SYMBOLS_KEEP:-40}"
disk_use_root="${HIMAWARI_OPS_DISK_USE_ROOT:-/}"
disk_use_floor="${HIMAWARI_OPS_DISK_USE_FLOOR:-104857600}"
draft_probe_root="${HIMAWARI_OPS_DRAFT_PROBE_ROOT:-/var/tmp}"
mkfs_bin="${HIMAWARI_OPS_MKFS:-mkfs.ext4}"
draft_bulk_files="${HIMAWARI_OPS_DRAFT_BULK_FILES:-2000}"
draft_big_mb="${HIMAWARI_OPS_DRAFT_BIG_MB:-64}"
mount_bin="${HIMAWARI_OPS_MOUNT:-mount}"
umount_bin="${HIMAWARI_OPS_UMOUNT:-umount}"
judge_provider="${HIMAWARI_OPS_JUDGE_PROVIDER:-jev}"
judge_plan="${HIMAWARI_OPS_JUDGE_PLAN:-opencode-go}"
judge_url="${HIMAWARI_OPS_JUDGE_URL:-https://opencode.ai/inference/go/systemone/v1}"
judge_keyless_url=http://localhost/
judge_idle_ms="${HIMAWARI_OPS_JUDGE_IDLE_MS:-100000}"

refuse() {
  echo "OPS_REFUSED $1: $2" >&2
  exit "${3:-64}"
}

serving_release() {
  if [[ -L "$install_root/current" ]]; then
    readlink -e "$install_root/current"
  else
    grep -oE "$(printf '%s' "$install_root/releases" | sed 's/[][\\.*^$/]/\\&/g')/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}" "$unit_path" 2> /dev/null | head -1
  fi
}

start_time_in_utc() {
  [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || return 1
  if [[ "$1" == *Z ]]; then
    printf '%s\n' "$1"
  else
    date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ 2> /dev/null
  fi
}

if [[ "$action" == masking-gap ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  rules_at=""
  IFS= read -r -t 2 rules_at || true
  rules_at="${rules_at//[[:space:]]/}"
  [[ "$rules_at" =~ ^[0-9a-f]{40}$ ]] || refuse MASKING_GAP_AT_INVALID "masking-gap needs at: the full commit whose masking rules to compare with" 64
  git -C "$mirror" merge-base --is-ancestor "$rules_at" main 2> /dev/null || refuse MASKING_GAP_AT_INVALID "that commit is not on main" 64
  serving="$(serving_release)"
  modules="$(find "${serving:-$install_root/none}" -maxdepth 5 -type d -path '*/node_modules/@himawari-agent/sensitive-capture' 2> /dev/null | head -1)"
  [[ -n "$modules" ]] || refuse MASKING_GAP_RELEASE_UNKNOWN "$unit_path names no release with its packages under $install_root/releases" 70
  modules="${modules%/@himawari-agent/sensitive-capture}"
  staging="$("$runuser_bin" -u "$service_account" -- mktemp -d)" || refuse MASKING_GAP_STAGING_FAILED "the service account could not make a temporary directory" 70
  trap '"$runuser_bin" -u "$service_account" -- rm -rf "$staging"' EXIT
  place() { git -C "$mirror" archive "$@" 2> /dev/null | "$runuser_bin" -u "$service_account" -- tar -x -C "$staging" 2> /dev/null; }
  place main scripts/operations/masking-gap.mjs && place "$rules_at" packages/sensitive-capture/src packages/application/src/services/model-egress.ts \
    || refuse MASKING_GAP_SOURCES_MISSING "the mirror lacks the script on main or the rules at that commit" 70
  echo "OPS_MASKGAP_COMPARED rules_at=$rules_at serving=${serving##*/}"
  cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$staging/scripts/operations/masking-gap.mjs" "$modules" "$staging" "$staging/built" "$config" "$state_root/state/secrets" 2> /dev/null | grep -E '^OPS_MASKGAP_[A-Z]+ '
  status="${PIPESTATUS[0]}"
  [[ "$status" -eq 0 ]] || refuse MASKING_GAP_FAILED "the comparison exited $status" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi
if [[ "$action" == typed-secret-count ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  typed_serving="$(serving_release)"
  typed_modules="$(find "${typed_serving:-$install_root/none}" -maxdepth 5 -type d -path '*/node_modules/@himawari-agent/platform-node' 2> /dev/null | head -1)"
  [[ -n "$typed_modules" ]] || refuse TYPED_SECRET_RELEASE_UNKNOWN "$unit_path names no release with its packages under $install_root/releases" 70
  typed_staging="$("$runuser_bin" -u "$service_account" -- mktemp -d)" || refuse TYPED_SECRET_STAGING_FAILED "the service account could not make a temporary directory" 70
  trap '"$runuser_bin" -u "$service_account" -- rm -rf "$typed_staging"' EXIT
  git -C "$mirror" archive main scripts/operations/typed-secret-count.mjs scripts/operations/masking-gap.mjs packages/sensitive-capture/src 2> /dev/null | "$runuser_bin" -u "$service_account" -- tar -x -C "$typed_staging" 2> /dev/null \
    || refuse TYPED_SECRET_SOURCES_MISSING "main in $mirror lacks the script or the rules" 70
  echo "OPS_TYPED_RULES at=$(git -C "$mirror" rev-parse main) serving=${typed_serving##*/}"
  cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$typed_staging/scripts/operations/typed-secret-count.mjs" "${typed_modules%/@himawari-agent/platform-node}" "$typed_staging" "$typed_staging/built" "$config" "$state_root/state/secrets" 2> /dev/null | grep -E '^OPS_TYPED_[A-Z]+ '
  typed_status="${PIPESTATUS[0]}"
  [[ "$typed_status" -eq 0 ]] || refuse TYPED_SECRET_COUNT_FAILED "the count exited $typed_status" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi
if [[ "$action" == first-word-probe ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  [[ -x "$node_bin" && -r "$config" ]] || refuse FIRST_WORD_UNAVAILABLE "$node_bin or $config is missing" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/first-word-probe.mjs scripts/operations/gateway-talk.mjs test/fixtures/call-first-word-eval/dataset.json 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse FIRST_WORD_SCRIPT_MISSING "main in $mirror has no scripts/operations/first-word-probe.mjs" 70
  chmod -R a+rX "$work"
  (cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$work/scripts/operations/first-word-probe.mjs" "$config" "$state_root/state/secrets" "$database" "$work/test/fixtures/call-first-word-eval/dataset.json" "$(dirname "$eval_rounds")/candidates.json") || refuse FIRST_WORD_UNANSWERED "the model that answers the chat did not answer; see the lines above" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi
if [[ "$action" == sight-probe ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  [[ -x "$node_bin" && -r "$config" ]] || refuse SIGHT_PROBE_UNAVAILABLE "$node_bin or $config is missing" 70
  serving="$(serving_release)"
  sight_words="$(find "${serving:-$install_root/none}" -maxdepth 8 -path '*/node_modules/@himawari-agent/prompt-catalog/dist/index.js' 2> /dev/null | head -1)"
  [[ -n "$sight_words" ]] || refuse SIGHT_PROBE_RELEASE_UNKNOWN "$unit_path names no release with its packages under $install_root/releases" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/sight-probe.mjs scripts/operations/gateway-talk.mjs test/fixtures/call-first-word-eval/dataset.json test/fixtures/live-view-eval/dataset.json test/fixtures/live-view-eval/photos 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse SIGHT_PROBE_SCRIPT_MISSING "main in $mirror has no scripts/operations/sight-probe.mjs" 70
  chmod -R a+rX "$work"
  (cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$work/scripts/operations/sight-probe.mjs" "$config" "$state_root/state/secrets" "$database" "$sight_words" "$work/test/fixtures" "$(dirname "$eval_rounds")/candidates.json") || refuse SIGHT_PROBE_UNANSWERED "seeing is off or a line went unanswered; see the lines above" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi
if [[ "$action" == last-request-probe ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  serving="$(serving_release)"
  asking_program="$(find "$serving" -maxdepth 7 -path '*/node_modules/@himawari-agent/agent-service/dist/main.js' 2> /dev/null | head -1)"
  [[ -n "$serving" && -n "$asking_program" && -e "$(dirname "$asking_program")/ask-last-again.js" ]] \
    || refuse RELEASE_LACKS_COMMAND "the serving release ${serving##*/} cannot ask the last request again yet; wait for the deploy that carries it" 70
  echo "OPS_MODEL last_connection {\"slowStartAfterIdle\":\"$(cat /proc/sys/net/ipv4/tcp_slow_start_after_idle 2> /dev/null || echo unknown)\",\"congestion\":\"$(cat /proc/sys/net/ipv4/tcp_congestion_control 2> /dev/null || echo unknown)\"}"
  (cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$asking_program" ask-last-again --config "$config" --secret-dir "$state_root/state/secrets" 2> /dev/null | grep -E '^OPS_MODEL last_[a-z_]+ ')
  [[ "$?" -eq 0 ]] || refuse LAST_REQUEST_UNANSWERED "something went unanswered; see the lines above" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi
if [[ "$action" == exam-candidates ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  [[ -x "$node_bin" ]] || refuse EXAM_CANDIDATES_NODE_MISSING "$node_bin is not executable" 70
  (cd /tmp && "$node_bin" - "$(dirname "$eval_rounds")/candidates.json" "$eval_rounds" <<'JS'
const { existsSync, readFileSync } = require("node:fs");
const [candidates, rounds] = process.argv.slice(2);
if (existsSync(candidates)) console.log(`OPS_EVAL_EXAM_CANDIDATES ${JSON.stringify(JSON.parse(readFileSync(candidates, "utf8")))}`);
else console.log("OPS_EVAL_EXAM_CANDIDATES_MISSING the service has not written its list yet");
for (const line of existsSync(rounds) ? readFileSync(rounds, "utf8").split("\n").filter(Boolean) : []) {
  const { suite, questionsSha256, recordedAt, exam, questions } = JSON.parse(line);
  if (!exam) continue;
  console.log(`OPS_EVAL_EXAM_ROUND ${JSON.stringify({ suite, questionsSha256, recordedAt, exam, questions: questions.map(({ id, ok, usd }) => ({ id, ok, usd })) })}`);
}
JS
  ) || refuse EXAM_CANDIDATES_UNREADABLE "the list or the results could not be read" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

[[ "$action" == diagnose || "$action" == cloud-voice-probe || "$action" == restart || "$action" == senses || "$action" == heartbeat-install || "$action" == testflight-daily-install || "$action" == voice-front-install || "$action" == picture-maker-install || "$action" == phone-line-install || "$action" == phone-line-status || "$action" == testflight-daily-status || "$action" == testflight-daily-trigger || "$action" == computers || "$action" == browser-restart || "$action" == computers-probe || "$action" == project-computers-probe || "$action" == project-github-probe || "$action" == projects-github-key-install || "$action" == browser-errands || "$action" == browser-walk || "$action" == day-review || "$action" == draft-layer-probe || "$action" == deploy-host || "$action" == backup-status || "$action" == backup-run || "$action" == backup-restore-drill || "$action" == backup-prove || "$action" == backup-cloudflare-install || "$action" == push-test || "$action" == keepalive-status || "$action" == keepalive-install || "$action" == connection-probe || "$action" == cache-probe || "$action" == judge-check || "$action" == judge-install || "$action" == judge-keys || "$action" == connection-trial || "$action" == gateway-models || "$action" == magpie-update || "$action" == eval-chats || "$action" == run-trace || "$action" == run-timeline || "$action" == run-steps || "$action" == budget-ledger || "$action" == action-ledger || "$action" == task-tree || "$action" == rule-book || "$action" == memory-tentative || "$action" == memory-changes || "$action" == developer-facts || "$action" == developer-pages || "$action" == owed-things || "$action" == tool-context || "$action" == developer-numbers || "$action" == db-size || "$action" == disk-use || "$action" == model-wait || "$action" == chat-apps || "$action" == app-tools || "$action" == push-history || "$action" == voice-calls || "$action" == recall-use || "$action" == speech-probe || "$action" == eval-record || "$action" == eval-record-key || "$action" == real-jobs || "$action" == memory-corrections || "$action" == release-record || "$action" == app-symbols || "$action" == inbox-requeue || "$action" == request-shapes-restore ]] || refuse ACTION_INVALID "only request-shapes-restore, inbox-requeue, diagnose, restart, senses, heartbeat-install, testflight-daily-install, voice-front-install, picture-maker-install, phone-line-install, phone-line-status, testflight-daily-status, testflight-daily-trigger, computers, browser-restart, computers-probe, project-computers-probe, project-github-probe, browser-errands, browser-walk, day-review, draft-layer-probe, deploy-host, backup-status, backup-run, backup-restore-drill, backup-prove, push-test, keepalive-status or keepalive-install, connection-probe, cache-probe, judge-check, judge-install, judge-keys, connection-trial, gateway-models, magpie-update, eval-chats, run-trace, run-timeline, run-steps, budget-ledger, action-ledger, task-tree, rule-book, memory-tentative, memory-changes, developer-facts, developer-pages, owed-things, tool-context, developer-numbers, db-size, disk-use, model-wait, chat-apps, app-tools, push-history, voice-calls, recall-use, speech-probe, eval-record, eval-record-key, real-jobs, memory-corrections, release-record, app-symbols"
[[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70

service_line() {
  echo "OPS_SERVICE $1 $("$systemctl_bin" show "$1" --no-pager -p ActiveState -p SubState -p ActiveEnterTimestamp -p NRestarts -p MainPID -p MemoryCurrent -p TasksCurrent 2>&1 | tr '\n' ' ')"
}

service_memory_line() {
  local group="$cgroup_root/system.slice/$1" stat="memory_stat=unavailable" processes="" pid line
  [[ -r "$group/memory.stat" ]] && stat="$(awk '$1=="anon"||$1=="file"||$1=="shmem"||$1=="kernel"{printf "%s_mb=%d ", $1, $2/1048576}' "$group/memory.stat")"
  if [[ -r "$group/cgroup.procs" ]]; then
    while read -r pid; do
      line="$(ps -o pid=,rss=,args= -p "$pid" 2>/dev/null | tr -s ' ' | sed 's/^ //' | cut -c1-120)"
      [[ -n "$line" ]] && processes+="$line;"
    done < "$group/cgroup.procs"
  fi
  echo "OPS_SERVICE_MEMORY $1 ${stat% } processes_rss_kb=${processes:-unavailable}"
}

summary() {
  service_line "$unit"
  service_memory_line "$unit"
  for side in $side_units; do service_line "$side"; done
  echo "OPS_HOST load=$(cut -d' ' -f1-3 /proc/loadavg) memory_available_mb=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo) root_free=$(df -h --output=avail / | tail -1 | tr -d ' ')"
  local errors warnings
  errors="$("$journalctl_bin" -u "$unit" --since "$window" --no-pager -q -p err 2>/dev/null | wc -l)"
  warnings="$("$journalctl_bin" -u "$unit" --since "$window" --no-pager -q -p warning 2>/dev/null | wc -l)"
  echo "OPS_JOURNAL_COUNTS since=\"$window\" err=$errors warning_or_worse=$warnings"
  local events
  events="$("$journalctl_bin" -u "$unit" --since "$window" --no-pager -q -o cat 2>/dev/null | grep -oE '"event":"[a-z_.]+"|"code":"[A-Z0-9_]+"|"reasonCode":"[A-Z0-9_]+"|"lastDrop":"[A-Za-z]+"' | sort | uniq -c | sort -rn | head -40 | awk '{print $2 "=" $1}' | tr '\n' ' ')"
  echo "OPS_JOURNAL_NAMES ${events:-none}"
  local episode_failures
  episode_failures="$("$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"memory-episode.failed"' | grep -oE '"timestamp":"[0-9]{4}-[0-9]{2}-[0-9]{2}|"code":"[A-Z0-9_]+"' | paste -d' ' - - | sed -E 's/"timestamp":"//; s/"code":"([A-Z0-9_]+)"/\1/' | sort | uniq -c | awk '{print $2 "/" $3 "=" $1}' | tr '\n' ' ')"
  echo "OPS_MEMORY_EPISODE_FAILURES since=\"30 days ago\" ${episode_failures:-none}"
  local background_failures
  background_failures="$("$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"memory-background.failed"' | grep -oE '"timestamp":"[0-9]{4}-[0-9]{2}-[0-9]{2}|"work":"[a-z-]+"|"code":"[A-Z0-9_]+"' | paste -d' ' - - - | sed -E 's/"timestamp":"//; s/"work":"([a-z-]+)"/\1/; s/"code":"([A-Z0-9_]+)"/\1/' | sort | uniq -c | awk '{print $2 "/" $3 "/" $4 "=" $1}' | tr '\n' ' ')"
  echo "OPS_MEMORY_BACKGROUND_FAILURES since=\"30 days ago\" ${background_failures:-none}"
  local background_sites
  background_sites="$("$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"memory-background.failed"' | grep -F '"site":"' | sed -nE 's/.*"timestamp":"([^"]+)".*"work":"([a-z-]+)".*"code":"([A-Z0-9_]+)".*"site":"([^"]*)".*/\2|\3|\4|\1/p' | awk -F'|' '{key = $1 "|" $2 "|" $3; count[key]++; last[key] = $4} END {for (key in count) print key "|" count[key] "|" last[key]}' | sort | head -20 | tr '\n' ';')"
  echo "OPS_MEMORY_BACKGROUND_SITES since=\"30 days ago\" ${background_sites:-none}"
  local exam_holds
  exam_holds="$("$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"memory-background.exam_hold"' | sed -nE 's/.*"timestamp":"([^"]+)".*"work":"([a-z-]+)".*"held":(true|false).*/\2|\3|\1/p' | awk -F'|' '{last[$1] = $2 "|" $3} END {for (work in last) print work "|" last[work]}' | sort | tr '\n' ';')"
  echo "OPS_MEMORY_EXAM_HOLD work|held|since ${exam_holds:-none}"
  if [[ -x "$node_bin" && -f "$database" ]]; then
    (cd /tmp && "$node_bin" --no-warnings - "$database" "$config" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const since = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
const terminal = ["completed", "failed", "cancelled"];
console.log(`OPS_RUNS_BY_STATUS ${JSON.stringify(all("SELECT status, count(*) AS n FROM runs GROUP BY status ORDER BY status"))}`);
console.log(`OPS_RUNS_OPEN ${JSON.stringify(all("SELECT id, thread_id, status, created_at, updated_at FROM runs WHERE status NOT IN (?, ?, ?) ORDER BY created_at", ...terminal))}`);
console.log(`OPS_RUNS_RECENT ${JSON.stringify(all("SELECT id, thread_id, status, created_at, updated_at FROM runs WHERE created_at > ? ORDER BY created_at", since))}`);
console.log(`OPS_RUNS_CUT_SHORT ${JSON.stringify(all("SELECT c.diagnostic_code AS code, r.status, count(*) AS n, min(c.updated_at) AS first, max(c.updated_at) AS last FROM run_coordination_checkpoints c JOIN runs r ON r.id = c.run_id WHERE c.diagnostic_code IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2"))}`);
console.log(`OPS_RUNS_SUBTHREADS ${JSON.stringify(all("SELECT status, count(*) AS n, min(created_at) AS first, max(created_at) AS last FROM subthreads GROUP BY status"))}`);
console.log(`OPS_MESSAGES_BY_THREAD ${JSON.stringify(all("SELECT m.thread_id AS thread, count(*) AS messages, sum(m.role = 'owner') AS owner_messages, sum(coalesce(length(p.ciphertext), 0)) AS bytes, max(coalesce(length(p.ciphertext), 0)) AS max_bytes, sum(coalesce(length(p.ciphertext), 0) > 4000) AS over_4k FROM thread_messages m JOIN payloads p ON p.ref = m.content_ref GROUP BY m.thread_id ORDER BY messages DESC LIMIT 5"))}`);
const dreams = all("SELECT b.id, b.status, b.attempts, b.error_code, b.started_at, b.finished_at, b.source_through_at, b.undone_at, (SELECT count(*) FROM memory_change_batch_items i WHERE i.batch_id = b.id AND i.action = 'created') AS created, (SELECT count(*) FROM memory_change_batch_items i WHERE i.batch_id = b.id AND i.action = 'updated') AS updated, (SELECT count(*) FROM memory_change_batch_items i WHERE i.batch_id = b.id AND i.action = 'trashed') AS trashed FROM memory_change_batches b WHERE b.kind = 'dream' ORDER BY b.started_at DESC LIMIT 5");
console.log(`OPS_MEMORY_DREAMS ${JSON.stringify(dreams)}`);
console.log(`OPS_MEMORY_EPISODE_LAG ${JSON.stringify(all("SELECT t.id AS thread, COALESCE((SELECT max(e.last_sequence) FROM memory_episodes e WHERE e.thread_id = t.id AND e.source = 'day_summary'), 0) AS summarized_through, (SELECT max(e.created_at) FROM memory_episodes e WHERE e.thread_id = t.id AND e.source = 'day_summary') AS last_summary_at, (SELECT max(m.sequence) FROM thread_messages m WHERE m.thread_id = t.id AND m.internal = 0) AS last_sequence, (SELECT count(*) FROM thread_messages m WHERE m.thread_id = t.id AND m.internal = 0 AND m.sequence > COALESCE((SELECT max(e.last_sequence) FROM memory_episodes e WHERE e.thread_id = t.id AND e.source = 'day_summary'), 0)) AS unsummarized_messages, (SELECT min(m.committed_at) FROM thread_messages m WHERE m.thread_id = t.id AND m.internal = 0 AND m.sequence > COALESCE((SELECT max(e.last_sequence) FROM memory_episodes e WHERE e.thread_id = t.id AND e.source = 'day_summary'), 0)) AS oldest_unsummarized_at FROM threads t WHERE t.status = 'open' AND t.origin = 'owner' ORDER BY unsummarized_messages DESC LIMIT 10"))}`);
console.log(`OPS_MEMORY_EPISODES_BY_DAY ${JSON.stringify(all("SELECT day, source, count(*) AS n, max(created_at) AS last_created FROM memory_episodes GROUP BY day, source ORDER BY day DESC, source LIMIT 42"))}`);
console.log(`OPS_MEMORY_BATCHES_UNFINISHED ${JSON.stringify(all("SELECT id, kind, status, attempts, charged_attempts, error_code, started_at, finished_at, source_through_at FROM memory_change_batches WHERE status IN ('running', 'failed', 'gave_up') ORDER BY started_at DESC LIMIT 20"))}`);
console.log(`OPS_MEMORY_BATCH_ALLOCATIONS ${JSON.stringify(all("SELECT b.id AS batch, a.status, a.actual_cost_micros = 0 AS free, a.model_ref, a.estimated_cost_micros AS estimated_micros, count(*) AS n, sum(a.actual_cost_micros) AS actual_micros, min(a.operation_key) AS first_key, max(a.operation_key) AS last_key, min(a.reserved_at) AS first_at, max(a.reserved_at) AS last_at FROM memory_change_batches b JOIN model_budget_allocations a ON a.account_id = 'memory-batch:' || b.id WHERE b.status IN ('running', 'failed', 'gave_up') GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3 LIMIT 40"))}`);
console.log(`OPS_MEMORY_CASCADES ${JSON.stringify(all("SELECT coalesce(outcome, 'pending') AS outcome, count(*) AS n, max(requested_at) AS last_requested, max(done_at) AS last_done FROM memory_cascade_requests GROUP BY outcome ORDER BY outcome"))}`);
console.log(`OPS_MEMORY_DREAM_ITEMS ${JSON.stringify(Array.isArray(dreams) && dreams.length > 0 ? all("SELECT i.ordinal, i.action, i.memory_id, i.before_revision, i.after_revision, i.undone_revision, m.category, m.status, m.tentative, m.inference, m.evidence_verified, m.confidence_permille, m.revision, m.superseded_by FROM memory_change_batch_items i LEFT JOIN memory_records m ON m.id = i.memory_id WHERE i.batch_id = ? ORDER BY i.ordinal LIMIT 200", dreams[0].id) : [])}`);
console.log(`OPS_OWNER_MODEL ${JSON.stringify(all("SELECT model_ref, thinking_level, updated_at FROM owner_preferences"))}`);
console.log(`OPS_MODEL_UNAVAILABLE ${JSON.stringify(all("SELECT model_ref, provider, reason, http_status, found_at, checked_at FROM model_unavailability ORDER BY provider, model_ref"))}`);
console.log(`OPS_MODEL_INVOCATIONS ${JSON.stringify(all("SELECT model_ref, data_classification, source, status, count(*) AS n, max(reserved_at) AS last FROM model_invocation_identities WHERE reserved_at > ? GROUP BY model_ref, data_classification, source, status ORDER BY last", since))}`);
let descriptors;
try {
  descriptors = (JSON.parse(readFileSync(process.argv[3], "utf8")).modelDescriptors ?? []).map(
    ({ ref, role, provider, model, routingClass }) => ({ ref, role, provider, model, routingClass }),
  );
} catch (error) {
  descriptors = `ERROR ${error.message}`;
}
console.log(`OPS_MODEL_DESCRIPTORS ${JSON.stringify(descriptors)}`);
let web;
try {
  const policy = JSON.parse(readFileSync(process.argv[3], "utf8")).runPolicy ?? {};
  web = Object.fromEntries(["publicSearch", "publicFetch"].map((key) => [key, policy[key] ? { providers: policy[key].providers ?? null } : null]));
} catch (error) {
  web = `ERROR ${error.message}`;
}
console.log(`OPS_WEB_ROUTES ${JSON.stringify(web)}`);
JS
    ) 2>&1 | cut -c1-6000
  else
    echo "OPS_RUNS unavailable node=$node_bin database=$database"
  fi
}

senses_report() {
  if [[ -x "$node_bin" && -f "$database" ]]; then
    (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const since = Date.now() - 6 * 86400 * 1000;
const show = (name, value) => console.log(`${name} ${JSON.stringify(value)}`);
show("SENSES_DEVICES", all("SELECT id, kind, status, last_seen_at FROM paired_devices ORDER BY last_seen_at"));
show("SENSES_SUPPORTED_ACTIONS", all("SELECT id, supported_actions FROM paired_devices WHERE status = 'active' ORDER BY last_seen_at"));
show("SENSES_DEVICE_ABILITIES", all("SELECT device_id, action, choice, revision, updated_at FROM device_ability_choices ORDER BY device_id, action"));
show("SENSES_DEVICE_ACTIONS", all("SELECT action, state, reason_code, count(*) AS n, max(created_at) AS last_created FROM device_actions GROUP BY 1, 2, 3 ORDER BY 1, 2"));
show("SENSES_RECENT_DEVICE_ACTIONS", all("SELECT action, state, reason_code, created_at, delivered_at, finished_at FROM device_actions ORDER BY created_at DESC LIMIT 30"));
show("SENSES_SETTINGS", all("SELECT revision, disabled_senses, paused_from, paused_until, limit_overrides, updated_at FROM perception_settings"));
show("SENSES_BY_DAY", all("SELECT local_day, device_id, type, json_extract(evidence, '$.subtype') AS subtype, capture_source, status, count(*) AS n, datetime(max(occurred_at_ms) / 1000, 'unixepoch') AS last_occurred, datetime(max(received_at_ms) / 1000, 'unixepoch') AS last_received FROM perception_records WHERE received_at_ms > ? OR occurred_at_ms > ? GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 3, 4", since, since));
show("SENSES_RECEIVED_BY_HOUR", all("SELECT strftime('%Y-%m-%dT%H', received_at_ms / 1000, 'unixepoch') AS hour, device_id, count(*) AS n FROM perception_records WHERE received_at_ms > ? GROUP BY 1, 2 ORDER BY 1", since));
show("SENSES_LAST_BY_TYPE", all("SELECT device_id, type, json_extract(evidence, '$.subtype') AS subtype, datetime(max(occurred_at_ms) / 1000, 'unixepoch') AS last_occurred, datetime(max(received_at_ms) / 1000, 'unixepoch') AS last_received, count(*) AS n FROM perception_records GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"));
show("SENSES_HEALTH_RECORDS", all("SELECT type, count(*) AS n, sum(local_day <= date('now', '-30 days')) AS older_than_30_days, min(local_day) AS first_day, max(local_day) AS last_day FROM perception_records WHERE type LIKE 'health.%' GROUP BY 1 ORDER BY 1"));
show("SENSES_HEALTH_FALLBACK", all("SELECT switched_on, datetime(as_of_ms / 1000, 'unixepoch') AS as_of, (SELECT count(*) FROM health_fallback_days) AS days, (SELECT min(day) FROM health_fallback_days) AS first_day, (SELECT max(day) FROM health_fallback_days) AS last_day, (SELECT count(DISTINCT kind.key) FROM health_fallback_days, json_each(figures) AS kind) AS kinds FROM health_fallback"));
JS
    ) 2>&1 | cut -c1-20000
  else
    echo "SENSES unavailable node=$node_bin database=$database"
  fi
  echo "== perception and device lines in the journal since 2 days ago"
  "$journalctl_bin" -u "$unit" --since "2 days ago" --no-pager -q -o cat 2>/dev/null | grep -E 'perception|device\.|health|mirror|track' | grep -oE '"event":"[a-z_.]+"|"code":"[A-Z0-9_]+"|"path":"[a-z/]+"|"status":[0-9]+' | sort | uniq -c | sort -rn | head -60
}

origin_report() {
  echo "== busy processes and what started them"
  local pid parent unit_name
  for pid in $(ps -eo pid=,pcpu= --sort=-pcpu 2>/dev/null | awk '$2 >= 30 {print $1}' | head -5); do
    echo "-- pid $pid"
    ps -o pid=,ppid=,user=,lstart=,etimes=,pcpu=,pmem=,args= -p "$pid" 2>&1 | cut -c1-600
    echo "cgroup $(tr '\n' ' ' < "/proc/$pid/cgroup" 2>&1)"
    parent="$pid"
    while parent="$(ps -o ppid= -p "$parent" 2>/dev/null | tr -d ' ')" && [[ -n "$parent" && "$parent" != 0 ]]; do
      echo "parent $(ps -o pid=,user=,lstart=,args= -p "$parent" 2>&1 | cut -c1-400)"
      [[ "$parent" == 1 ]] && break
    done
    unit_name="$(grep -oE '[^/]+\.(service|scope)' "/proc/$pid/cgroup" 2>/dev/null | tail -1)"
    if [[ -n "$unit_name" ]]; then
      "$systemctl_bin" show "$unit_name" --no-pager -p Id -p FragmentPath -p ExecStart -p User -p TriggeredBy -p ActiveEnterTimestamp 2>&1 | head -20
      "$systemctl_bin" cat "$unit_name" --no-pager 2>&1 | head -60
    fi
  done
  echo "== timers"
  "$systemctl_bin" list-timers --all --no-pager 2>&1 | head -40
  echo "== recently changed unit files"
  ls -lt --time-style=full-iso /etc/systemd/system 2>&1 | head -20
  echo "== cron"
  for file in /etc/crontab /etc/cron.d/* /var/spool/cron/crontabs/*; do
    [[ -f "$file" ]] || continue
    echo "-- $file $(stat -c '%U %y' "$file" 2>&1)"
    grep -vE '^[[:space:]]*(#|$)' "$file" 2>&1 | cut -c1-400 | head -30
  done
  echo "== containers"
  "$docker_bin" ps -a --no-trunc --format '{{.ID}} {{.Image}} {{.Command}} {{.CreatedAt}} {{.Status}} {{.Names}}' 2>&1 | cut -c1-400 | head -30
  echo "== stress tools in the package logs"
  zgrep -hE 'stress' /var/log/dpkg.log* 2>&1 | head -20
  zgrep -hE -B4 'stress' /var/log/apt/history.log* 2>&1 | head -40
  echo "== logins"
  last -F -n 30 2>&1 | head -35
  "$journalctl_bin" -u ssh -u sshd --since "30 days ago" --no-pager -q -o cat 2>/dev/null \
    | sed -nE 's/^Accepted ([^ ]+) for ([^ ]+) from ([^ ]+) port [0-9]+ ssh2:? ?(.*)$/accepted \2 \3 \1 \4/p' \
    | sort | uniq -c | sort -rn | head -30
  echo "failed or invalid user attempts in 30 days: $("$journalctl_bin" -u ssh -u sshd --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -cE 'Failed (password|publickey)|Invalid user')"
}

retired_instruction_report() {
  echo "== retired runPolicy.systemInstruction"
  local file
  for file in "$config" $(ls -1dt "$state_root"/*-evidence*/original-config.json 2>/dev/null | head -5); do
    [[ -f "$file" ]] || continue
    echo "-- $file"
    "$node_bin" --no-warnings -e 'const value = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).runPolicy?.systemInstruction; console.log(value === undefined ? "absent" : JSON.stringify(value));' "$file" 2>&1 | head -5
  done
  echo "== newest deploy copy that still has runPolicy.systemInstruction"
  "$node_bin" --no-warnings -e '
const fs = require("node:fs");
for (const file of process.argv.slice(1)) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8")).runPolicy?.systemInstruction;
  } catch {
    continue;
  }
  if (value === undefined) continue;
  console.log(`-- ${file}`);
  console.log(JSON.stringify(value));
  process.exit(0);
}
console.log("none");
' $(ls -1dt "$state_root"/*-evidence*/original-config.json 2>/dev/null) 2>&1 | head -5
}

sealed() {
  local work
  work="$(mktemp -d)"
  {
    if [[ "${1:-}" == senses ]]; then senses_report; fi
    echo "== $unit since $window"
    "$journalctl_bin" -u "$unit" --since "$window" --no-pager -q 2>&1 | tail -4000
    for side in $side_units; do
      echo "== $side since $window"
      "$journalctl_bin" -u "$side" --since "$window" --no-pager -q 2>&1 | tail -400
    done
    echo "== processes"
    ps -eo pid,ppid,user,etimes,pcpu,pmem,stat,comm --sort=-pcpu 2>&1 | head -40
    origin_report
    retired_instruction_report
    echo "== established connections by process"
    ss -tnpH state established 2>&1 | grep -oE 'users:\(\("[^"]+"' | sort | uniq -c | sort -rn | head -20
  } > "$work/plain" 2>&1
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$work/key"
  if openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$work/key" -in "$work/plain" -out "$work/body" \
    && openssl pkeyutl -encrypt -pubin -inkey "$public_key" -pkeyopt rsa_padding_mode:oaep -in "$work/key" -out "$work/key.sealed"; then
    echo "OPS_SEALED_KEY $(base64 -w0 "$work/key.sealed")"
    echo "OPS_SEALED_BEGIN"
    gzip -c "$work/body" | base64 -w 76
    echo "OPS_SEALED_END bytes=$(wc -c < "$work/plain")"
  else
    echo "OPS_SEALED_FAILED openssl could not seal the diagnostics"
  fi
  rm -rf "$work"
}

window_failures_report() {
  local start end work
  start="$(date -u -d "$timeline_at" +%s)"
  end=$(( start + 3 * 3600 ))
  work="$(mktemp -d)"
  "$journalctl_bin" -u "$unit" --since "@$start" --until "@$end" --no-pager -q -o cat 2>/dev/null \
    | grep -E '"event":"[a-z_.-]*(failed|rejected|error)[a-z_.-]*"|"event":"judgment\.unanswered"|"terminalStatus":"failed"' > "$work/service" || true
  for side in $side_units; do
    "$journalctl_bin" -u "$side" --since "@$start" --until "@$end" --no-pager -q -o cat 2>/dev/null \
      | grep -E ' (answered|failed|error|refused|timeout|reset)' >> "$work/side" || true
  done
  touch "$work/side"
  head -400 "$work/service" | while IFS= read -r line; do
    echo "OPS_TIMELINE_WINDOW_FAILURE $(grep -oE '"(timestamp|event|kind|runId|code|diagnosticCode|reasonCode|terminalStatus|status|sentAfterMs)":"?[A-Za-z0-9_.:+-]*"?|"message":"provider_status_[0-9]+"' <<< "$line" | tr '\n' ' ')"
  done
  head -400 "$work/side" | grep -oE '^[0-9/]+ [0-9:]+ [a-z-]+: .* (answered|failed: ?) ?[0-9]{3}' \
    | sed -E 's#^([0-9/]+ [0-9:]+) ([a-z-]+): .*(answered|failed:) ?([0-9]{3})$#OPS_TIMELINE_WINDOW_GATEWAY at=\1 part=\2 status=\4#' || true
  echo "OPS_TIMELINE_WINDOW_FAILURE_LINES service=$(wc -l < "$work/service") side=$(wc -l < "$work/side")"
  rm -rf "$work"
}

take_lock() {
  if [[ -n "$lock_file" ]]; then
    exec 9> "$lock_file"
    flock -n 9 || refuse BUSY "a deploy holds $lock_file; not touching the service in the middle of it" 75
  fi
}

restart_service() {
  "$systemctl_bin" restart "$unit" || refuse RESTART_FAILED "systemctl restart $unit failed" 70
  local deadline=$(( SECONDS + start_wait )) state=""
  while (( SECONDS < deadline )); do
    state="$("$systemctl_bin" is-active "$unit" 2>/dev/null || true)"
    [[ "$state" == active ]] && break
    sleep 2
  done
  [[ "$state" == active ]] || { service_line "$unit"; refuse NOT_ACTIVE "$unit is $state after restart" 70; }
  echo "OPS_RESTARTED $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  service_line "$unit"
}

if [[ "$action" == restart ]]; then
  take_lock
  echo "OPS_BEFORE_RESTART"
  summary
  sealed
  restart_service
  exit 0
fi

if [[ "$action" == heartbeat-install ]]; then
  heartbeat="$(mktemp -d)"
  trap 'rm -rf "$heartbeat"' EXIT
  git -C "$mirror" archive main scripts/operations/heartbeat "scripts/delivery-mode/instances/$instance.json" 2> /dev/null | tar -x -C "$heartbeat" 2> /dev/null || refuse HEARTBEAT_SCRIPT_MISSING "main in $mirror has no scripts/operations/heartbeat or instance $instance" 70
  HEARTBEAT_SYSTEMCTL="$systemctl_bin" bash "$heartbeat/scripts/operations/heartbeat/install-heartbeat.sh" install --instance "$heartbeat/scripts/delivery-mode/instances/$instance.json" > /dev/null || refuse HEARTBEAT_INSTALL_FAILED "the ping address read from standard input was refused or the units could not be installed; see the HEARTBEAT_ line above" 70
  echo "OPS_HEARTBEAT_INSTALLED timer=$("$systemctl_bin" is-active himawari-heartbeat.timer 2>&1)"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == testflight-daily-install ]]; then
  daily="$(mktemp -d)"
  trap 'rm -rf "$daily"' EXIT
  git -C "$mirror" archive main scripts/operations/testflight-daily scripts/operations/heartbeat "scripts/delivery-mode/instances/$instance.json" 2> /dev/null | tar -x -C "$daily" 2> /dev/null || refuse TESTFLIGHT_DAILY_SCRIPT_MISSING "main in $mirror has no scripts/operations/testflight-daily or instance $instance" 70
  TESTFLIGHT_DAILY_SYSTEMCTL="$systemctl_bin" bash "$daily/scripts/operations/testflight-daily/install-testflight-daily.sh" install --instance "$daily/scripts/delivery-mode/instances/$instance.json" > /dev/null || refuse TESTFLIGHT_DAILY_INSTALL_FAILED "the GitHub token read from standard input was refused or the units could not be installed; see the TESTFLIGHT_DAILY_ line above" 70
  echo "OPS_TESTFLIGHT_DAILY_INSTALLED trigger=$("$systemctl_bin" is-active himawari-testflight-daily-trigger.timer 2>&1) verify=$("$systemctl_bin" is-active himawari-testflight-daily-verify.timer 2>&1) nightly=$("$systemctl_bin" is-active himawari-testflight-daily-nightly.timer 2>&1) audit=$("$systemctl_bin" is-active himawari-testflight-daily-audit.timer 2>&1) push=$("$systemctl_bin" is-active himawari-testflight-push.path 2>&1)"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == voice-front-install ]]; then
  IFS= read -r -t 10 voice_key || true
  [[ "$voice_key" =~ ^ak-[A-Za-z0-9]{8,64}:as-[A-Za-z0-9]{8,64}$ ]] || refuse VOICE_FRONT_KEY_INVALID "standard input is not a Modal token id and secret joined by a colon" 70
  secret_name="$(git -C "$mirror" show main:scripts/voice-front/front.json 2> /dev/null | "$python_bin" -I -c 'import json, re, sys
secret = json.load(sys.stdin)["host"]["secret"]
name = secret["ref"] + "." + secret["version"]
sys.exit(1) if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", name) else print(name)' 2> /dev/null)" || refuse VOICE_FRONT_SETTINGS_MISSING "main in $mirror names no voice front secret in scripts/voice-front/front.json" 70
  secret_dir="$state_root/state/secrets"
  [[ -d "$secret_dir" && ! -L "$secret_dir" ]] || refuse VOICE_FRONT_SECRETS_MISSING "$secret_dir is not a directory" 70
  incoming="$(mktemp "$secret_dir/.voice-front.XXXXXX")" || refuse VOICE_FRONT_INSTALL_FAILED "no new file in $secret_dir" 70
  trap 'rm -f "$incoming"' EXIT
  printf '%s' "$voice_key" > "$incoming" && chmod 600 "$incoming" && "$chown_bin" "$service_account:$service_account" "$incoming" && mv -f "$incoming" "$secret_dir/$secret_name" || refuse VOICE_FRONT_INSTALL_FAILED "the key could not be written to $secret_dir" 70
  echo "OPS_VOICE_FRONT_INSTALLED secret=$secret_name bytes=$(stat -c %s "$secret_dir/$secret_name") mode=$(stat -c %a "$secret_dir/$secret_name")"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == picture-maker-install ]]; then
  IFS= read -r -t 10 picture_key || true
  [[ "$picture_key" =~ ^[A-Za-z0-9._|=+/:-]{20,512}$ ]] || refuse PICTURE_MAKER_KEY_INVALID "standard input is not one key of a drawing service" 70
  secret_dir="$state_root/state/secrets"
  [[ -d "$secret_dir" && ! -L "$secret_dir" ]] || refuse PICTURE_MAKER_SECRETS_MISSING "$secret_dir is not a directory" 70
  incoming="$(mktemp "$secret_dir/.picture-maker.XXXXXX")" || refuse PICTURE_MAKER_INSTALL_FAILED "no new file in $secret_dir" 70
  trap 'rm -f "$incoming"' EXIT
  printf '%s' "$picture_key" > "$incoming" && chmod 600 "$incoming" && "$chown_bin" "$service_account:$service_account" "$incoming" && mv -f "$incoming" "$secret_dir/picture-maker.v1" || refuse PICTURE_MAKER_INSTALL_FAILED "the key could not be written to $secret_dir" 70
  echo "OPS_PICTURE_MAKER_INSTALLED secret=picture-maker.v1 bytes=$(stat -c %s "$secret_dir/picture-maker.v1") mode=$(stat -c %a "$secret_dir/picture-maker.v1")"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == phone-line-install || "$action" == phone-line-status ]]; then
  phone_line="$(mktemp -d)"
  trap 'rm -rf "$phone_line"' EXIT
  git -C "$mirror" archive main scripts/phone-line 2> /dev/null | tar -x -C "$phone_line" 2> /dev/null || refuse PHONE_LINE_SCRIPT_MISSING "main in $mirror has no scripts/phone-line" 70
  phone_line_work=(status)
  [[ "$action" == phone-line-status ]] || phone_line_work=(install --secrets "$state_root/state/secrets" --owner "$service_account")
  bash "$phone_line/scripts/phone-line/install-phone-line.sh" "${phone_line_work[@]}" 2>&1 | sed -u 's/^PHONE_LINE_/OPS_PHONE_LINE_/' || exit "${PIPESTATUS[0]}"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == projects-github-key-install ]]; then
  secrets_dir="$state_root/state/secrets"
  key_file="$secrets_dir/projects-github.v1"
  [[ -d "$secrets_dir" ]] || refuse PROJECTS_GITHUB_SECRETS_MISSING "$secrets_dir is not there" 70
  incoming="$(mktemp "$secrets_dir/.incoming.XXXXXX")" || refuse PROJECTS_GITHUB_KEY_NOT_WRITTEN "$secrets_dir cannot be written" 70
  trap 'rm -f "$incoming"' EXIT
  head -c 4097 > "$incoming"
  key_bits="$("$node_bin" - "$incoming" 2> /dev/null <<'JS'
const { createPrivateKey } = require("node:crypto");
const { readFileSync } = require("node:fs");
const pem = readFileSync(process.argv[2]);
const key = pem.length <= 4096 ? createPrivateKey(pem) : undefined;
const bits = key?.asymmetricKeyType === "rsa" ? key.asymmetricKeyDetails.modulusLength : 0;
if (bits < 2048) process.exit(1);
console.log(bits);
JS
)" || refuse PROJECTS_GITHUB_KEY_INVALID "standard input is not the private key file GitHub gave for the App" 70
  if [[ -e "$key_file" ]]; then
    cmp -s "$incoming" "$key_file" || refuse PROJECTS_GITHUB_KEY_DIFFERS "$key_file holds another key; put a new key under a new version" 70
    echo "OPS_PROJECTS_GITHUB_KEY state=already_there bits=$key_bits"
  else
    { "$chown_bin" "$service_account:$service_account" "$incoming" && chmod 600 "$incoming" && mv -n "$incoming" "$key_file"; } || refuse PROJECTS_GITHUB_KEY_NOT_WRITTEN "$key_file could not be put in place" 70
    echo "OPS_PROJECTS_GITHUB_KEY state=installed bits=$key_bits"
  fi
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == testflight-daily-trigger ]]; then
  "$systemctl_bin" start himawari-testflight-daily-trigger.service > /dev/null 2>&1 || true
  echo "OPS_TESTFLIGHT_DAILY_TRIGGER result=$("$systemctl_bin" show himawari-testflight-daily-trigger.service -p Result --value 2>&1)"
  "$journalctl_bin" -u himawari-testflight-daily-trigger.service -n 5 --no-pager -o cat 2>&1 | grep -oE 'TESTFLIGHT_DAILY_[A-Z0-9_]+' | tail -1 | sed 's/^/OPS_TESTFLIGHT_DAILY_LOG trigger /'
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == testflight-daily-status ]]; then
  "$systemctl_bin" list-timers 'himawari-testflight-daily-*.timer' --no-pager 2>&1 | sed 's/^/OPS_TESTFLIGHT_DAILY_TIMER /'
  echo "OPS_TESTFLIGHT_DAILY_PUSH $("$systemctl_bin" is-active himawari-testflight-push.path 2>&1)"
  for name in trigger verify follow-up nightly audit; do
    "$journalctl_bin" -u "himawari-testflight-daily-$name.service" -n 5 --no-pager -o cat 2>&1 | grep -oE 'TESTFLIGHT_DAILY_[A-Z0-9_]+' | sed "s/^/OPS_TESTFLIGHT_DAILY_LOG $name /" || true
  done
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == eval-chats || "$action" == run-trace || "$action" == owed-things || "$action" == memory-changes ]]; then
  trace_since=""
  trace_choice=()
  if [[ "$action" == run-trace ]]; then
    IFS= read -r -t 2 trace_since || true
    trace_since="${trace_since//[[:space:]]/}"
    if [[ "$trace_since" =~ ^real-jobs:([a-z0-9][a-z0-9-]{0,63})$ ]]; then
      trace_choice=(--real-jobs "${BASH_REMATCH[1]}")
    else
      trace_since="$(start_time_in_utc "$trace_since")" || refuse RUN_TRACE_AT_INVALID "run-trace needs at, like 2026-12-15T09:00Z or 2026-12-15T18:00+09:00, or real-jobs:<round id>"
      trace_choice=(--since "$trace_since")
    fi
  fi
  serving="$(serving_release)"
  [[ -n "$serving" && -x "$serving/bin/himawari" ]] || refuse EVAL_CHATS_RELEASE_UNKNOWN "$unit_path names no release with bin/himawari under $install_root/releases" 70
  serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
  [[ -n "$serving_path" ]] || refuse EVAL_CHATS_ENVIRONMENT_UNKNOWN "$unit_path sets no PATH" 70
  release_command="export-chats"
  [[ "$action" == run-trace ]] && release_command="export-run-trace"
  [[ "$action" == owed-things ]] && release_command="export-owed"
  [[ "$action" == memory-changes ]] && release_command="export-memory-changes"
  admin_cli_dist="$(find "$serving" -maxdepth 6 -type d -path '*/node_modules/@himawari-agent/admin-cli/dist' 2> /dev/null | head -1)"
  [[ -n "$admin_cli_dist" ]] && grep -rqF -- "\"$release_command\"" "$admin_cli_dist" \
    || refuse RELEASE_LACKS_COMMAND "the serving release ${serving##*/} has no data $release_command yet; the ops script comes from main but the command runs from the serving release, so wait for the deploy that carries it" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" show main:scripts/operations/eval-export.pub.pem > "$work/eval.pub.pem" 2> /dev/null && [[ -s "$work/eval.pub.pem" ]] || refuse EVAL_CHATS_KEY_MISSING "main in $mirror has no scripts/operations/eval-export.pub.pem" 70
  staging="$("$runuser_bin" -u "$service_account" -- mktemp -d)" || refuse EVAL_CHATS_STAGING_FAILED "the service account could not make a temporary directory" 70
  cleanup_staging() { "$runuser_bin" -u "$service_account" -- rm -rf "$staging"; }
  if [[ "$action" == run-trace ]]; then
    outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data export-run-trace --live "${trace_choice[@]}" --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/chats" --operator run-trace 2>&1)"
  elif [[ "$action" == owed-things ]]; then
    outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data export-owed --live --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/chats" --operator owed-things 2>&1)"
  elif [[ "$action" == memory-changes ]]; then
    outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data export-memory-changes --live --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/chats" --operator memory-changes 2>&1)"
  else
    outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data export-chats --live --allow-unsealed --config "$config" --secret-dir "$state_root/state/secrets" --out "$staging/chats" --operator eval-chats 2>&1)"
  fi
  status=$?
  echo "OPS_EVAL_CHATS $(printf '%s' "$outcome" | tail -1 | grep -oE '"counts":\{[^}]*\}|"withheld":\{[^}]*\}' | tr '\n' ' ')"
  if [[ "$status" -ne 0 ]]; then
    cleanup_staging
    code="$(printf '%s' "$outcome" | grep -oE '"error":\{"code":"[A-Z][A-Z0-9_]{0,63}"' | tail -1 | cut -d'"' -f6)"
    refuse EVAL_CHATS_EXPORT_FAILED "the release CLI exited $status code=${code:-none}" 70
  fi
  "$runuser_bin" -u "$service_account" -- tar -C "$staging" -czf - chats > "$work/plain"
  status=$?
  cleanup_staging
  [[ "$status" -eq 0 && -s "$work/plain" ]] || refuse EVAL_CHATS_ARCHIVE_FAILED "tar exited $status" 70
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$work/key"
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$work/key" -in "$work/plain" -out "$work/body" \
    && openssl pkeyutl -encrypt -pubin -inkey "$work/eval.pub.pem" -pkeyopt rsa_padding_mode:oaep -in "$work/key" -out "$work/key.sealed" \
    || refuse EVAL_CHATS_SEAL_FAILED "openssl could not seal the export" 70
  echo "OPS_SEALED_KEY $(base64 -w0 "$work/key.sealed")"
  echo "OPS_SEALED_BEGIN"
  gzip -c "$work/body" | base64 -w 76
  echo "OPS_SEALED_END bytes=$(wc -c < "$work/plain")"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == push-test ]]; then
  serving="$(serving_release)"
  [[ -n "$serving" && -x "$serving/bin/himawari" ]] || refuse PUSH_TEST_RELEASE_UNKNOWN "$unit_path names no release with bin/himawari under $install_root/releases" 70
  serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
  [[ -n "$serving_path" ]] || refuse PUSH_TEST_ENVIRONMENT_UNKNOWN "$unit_path sets no PATH" 70
  outcome="$("$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" push test --config "$config" --secret-dir "$state_root/state/secrets" 2>&1)"
  status=$?
  echo "OPS_PUSH_TEST $(printf '%s' "$outcome" | tr '\n' ' ' | cut -c1-2000 | sed 's/ *$//')"
  [[ "$status" -eq 0 ]] || refuse PUSH_TEST_FAILED "the release CLI exited $status" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == connection-probe ]]; then
  [[ -x "$node_bin" ]] || refuse CONNECTION_PROBE_NODE_MISSING "$node_bin is not executable" 70
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [configPath, secretDir, databasePath] = process.argv.slice(1);
const word = (value) => (typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(value) ? value : "other");
const say = (name, value) => console.log(`OPS_CONNECTION ${name} ${value}`);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const app = (config.runPolicy?.appConnections ?? []).find((entry) => entry.name === "github");
if (!app) { say("config", "github_entry_missing"); process.exit(0); }
const reference = (config.secretReferences ?? []).find((entry) => entry.ref === app.clientSecretRef && entry.purpose === "app-connection-client");
if (!reference) say("config", "github_secret_reference_missing");
const origin = String(config.publicOrigin ?? "https://himawari.siyi.win").replace(/\/$/u, "");
const redirectUri = `${origin}/api/connections/v1/callback`;
say("redirect_uri", redirectUri);
say("client_id_shape", /^Iv[0-9]\.[0-9a-f]{16}$|^Iv[0-9]+[A-Za-z0-9]{10,}$/u.test(app.clientId) ? "github_app" : "unexpected");
let secret;
if (reference) {
  try {
    secret = readFileSync(`${secretDir}/${reference.ref}.${reference.version}`, "utf8").trim();
    say("secret_file", "readable");
  } catch (error) {
    say("secret_file", `unreadable ${word(error.code)}`);
  }
}
if (secret) {
  const answer = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: secret, code: "invalid-code-for-probe", redirect_uri: redirectUri }),
  });
  const body = await answer.json().catch(() => ({}));
  say("token_endpoint", `status=${answer.status} error=${word(body.error)}`);
}
const page = await fetch(`https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", state: "probe" })}`, { redirect: "manual" });
const text = await page.text();
const location = page.headers.get("location");
say("authorize_page", `status=${page.status} location=${location ? new URL(location, "https://github.com").pathname : "none"} mentions_redirect_uri=${/redirect_uri/iu.test(text)}`);
const database = new DatabaseSync(databasePath, { readOnly: true });
say("stored_connections", JSON.stringify(database.prepare("SELECT name, status, connected_at, updated_at FROM app_connections").all()));
const pixels = (mark) => {
  const bytes = Buffer.from(String(mark ?? "").split(",")[1] ?? "", "base64");
  return bytes.subarray(1, 4).toString("latin1") === "PNG" ? bytes.readUInt32BE(16) : mark ? "not_png" : "none";
};
for (const { name, mark_light: light, mark_dark: dark, read_at: readAt } of database.prepare("SELECT name, mark_light, mark_dark, read_at FROM app_connection_profiles").all())
  say("logo_pixels", `${word(name)} light=${pixels(light)} dark=${pixels(dark)} read_at=${readAt}`);
' "$config" "$state_root/state/secrets" "$database" 2>&1 | sed -E 's/^/OPS_CONNECTION_RAW /' | cut -c1-600
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == cache-probe ]]; then
  [[ -x "$node_bin" ]] || refuse CACHE_PROBE_NODE_MISSING "$node_bin is not executable" 70
  magpie_start="$("$systemctl_bin" show magpie.service --no-pager -p ExecStart 2>&1 | grep -oE 'path=[^ ;]+' | head -1)"
  echo "OPS_CACHE_PROBE magpie_start ${magpie_start:-unknown}"
  magpie_bin="${magpie_start#path=}"
  if [[ -n "$magpie_start" && -r "$magpie_bin" ]]; then
    echo "OPS_CACHE_PROBE magpie_version_strings $(grep -aoE 'v0\.1\.[0-9]{3,5}' "$magpie_bin" 2> /dev/null | sort | uniq -c | sort -rn | head -3 | tr -s ' \n' ' ')"
  fi
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const [configPath, secretDir, databasePath] = process.argv.slice(1);
const say = (name, value) => console.log(`OPS_CACHE_PROBE ${name} ${typeof value === "string" ? value : JSON.stringify(value)}`);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const primary = (config.modelDescriptors ?? []).find((entry) => entry.role === "primary" && entry.provider === "magpie" && typeof entry.baseUrl === "string");
if (!primary) { say("config", "magpie_primary_missing"); process.exit(0); }
const reference = (config.secretReferences ?? []).find((entry) => entry.ref === primary.secretRef);
if (!reference) { say("config", "magpie_secret_reference_missing"); process.exit(0); }
const key = readFileSync(`${secretDir}/${reference.ref}.${reference.version}`, "utf8").trim();
const base = primary.baseUrl.replace(/\/$/u, "");
const database = new DatabaseSync(databasePath, { readOnly: true });
const owner = database.prepare("SELECT model_ref FROM owner_preferences LIMIT 1").get()?.model_ref ?? "";
const model = owner.startsWith("magpie:") ? owner.slice("magpie:".length) : primary.model;
say("model", model);
const listed = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}` } });
const catalog = await listed.json().catch(() => ({}));
const entries = Array.isArray(catalog.data) ? catalog.data : [];
say("catalog_fields", [...new Set(entries.flatMap((entry) => Object.keys(entry)))].sort());
say("catalog_entry", JSON.stringify(entries.find((entry) => entry.id === model) ?? null).slice(0, 3000));
const filler = Array.from({ length: 5200 }, (_, index) => `w${index % 97}`).join(" ");
const ask = async (variant, nonce, marks) => {
  const started = Date.now();
  const response = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01", ...marks },
    body: JSON.stringify({ model, max_tokens: 1, stream: false, system: [{ type: "text", text: `probe ${nonce} ${filler}`, cache_control: { type: "ephemeral", ttl: "1h" } }], messages: [{ role: "user", content: "Reply with OK." }] }),
  });
  const text = await response.text();
  let usage = null;
  try { usage = JSON.parse(text).usage ?? null; } catch {}
  say(variant, { status: response.status, ms: Date.now() - started, provider: response.headers.get("x-magpie-provider"), answered: response.headers.get("x-magpie-model"), usage, error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300) });
};
for (const [variant, marks] of [["plain", {}], ["client_marks", { "x-magpie-cache-marks": "client" }]]) {
  const nonce = randomUUID();
  await ask(`${variant}_first`, nonce, marks);
  await ask(`${variant}_second`, nonce, marks);
}
const shape = async (variant, extra) => {
  const response = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model, max_tokens: 16, stream: false, messages: [{ role: "user", content: "Reply with OK." }], ...extra }),
  });
  const text = await response.text();
  let usage = null;
  try { usage = JSON.parse(text).usage ?? null; } catch {}
  say(`shape_${variant}`, { status: response.status, usage, error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 400) });
};
for (const [variant, extra] of [["no_thinking", {}], ["thinking_disabled", { thinking: { type: "disabled" } }], ["reasoning_effort_none", { reasoning_effort: "none" }], ["thinking_disabled_reasoning_effort_none", { thinking: { type: "disabled" }, reasoning_effort: "none" }], ["thinking_between_tools", { thinking: { type: "between_tools" } }], ["temperature", { temperature: 0.2 }]]) await shape(variant, extra);
for (const entry of entries) say("catalog_endpoints", [entry.id, entry.native_endpoints ?? null, entry.capabilities ?? null, entry.pricing ?? null]);
const messagesModel = [model, primary.model, ...entries.map((entry) => entry.id)].find((id) => (entries.find((entry) => entry.id === id)?.native_endpoints ?? []).includes("/v1/messages"));
if (!messagesModel) { say("inline", "no_messages_model"); process.exit(0); }
say("inline_model", messagesModel);
const hour = { type: "ephemeral", ttl: "1h" };
const lookup = { name: "probe_lookup", description: "Look up a word in the probe dictionary.", input_schema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] } };
const anchor = { name: "probe_echo", description: "Echo the given text back.", input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, cache_control: hour };
const placeholder = { name: "__pi_deferred_placeholder__", description: "Reserved placeholder. Never available. Never call this.", input_schema: { type: "object", properties: {}, required: [] }, defer_loading: true };
const last = (text) => ({ role: "user", content: [{ type: "text", text, cache_control: hour }] });
const inline = async (variant, nonce, messages, beta) => {
  const started = Date.now();
  const response = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01", ...(beta ? { "anthropic-beta": "inline-tools-2026-09-15" } : {}) },
    body: JSON.stringify({ model: messagesModel, max_tokens: 64, stream: false, thinking: { type: "disabled" }, system: [{ type: "text", text: `probe ${nonce} ${filler}`, cache_control: hour }], tools: [anchor, placeholder], messages }),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  say(variant, { status: response.status, ms: Date.now() - started, usage: parsed?.usage ?? null, stop: parsed?.stop_reason ?? null, called: (parsed?.content ?? []).filter((block) => block.type === "tool_use").map((block) => block.name), error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 400) });
  return parsed;
};
for (const beta of [true, false]) {
  const nonce = randomUUID();
  const tag = beta ? "inline_beta" : "inline_no_beta";
  const opening = [{ role: "user", content: "Reply with OK." }];
  await inline(`${tag}_first`, nonce, [last("Reply with OK.")], beta);
  const added = [...opening, { role: "assistant", content: "OK" }, last("Call probe_lookup with word set to sunflower."), { role: "system", content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: lookup } }] }];
  const answer = await inline(`${tag}_added`, nonce, added, beta);
  const call = (answer?.content ?? []).find((block) => block.type === "tool_use");
  if (!call) continue;
  await inline(`${tag}_after`, nonce, [...added, { role: "assistant", content: [call] }, { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "a yellow flower", cache_control: hour }] }], beta);
}
const effortBetas = "mid-conversation-output-config-2026-07-01,thinking-binding-controls-2026-08-01";
const level = (effort) => ({ role: "system", content: [], output_config: { effort } });
const effortTurn = async (variant, nonce, messages, top) => {
  const started = Date.now();
  const response = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01", "anthropic-beta": effortBetas },
    body: JSON.stringify({ model: messagesModel, max_tokens: 64, stream: false, thinking: { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } }, output_config: { effort: top }, system: [{ type: "text", text: `probe ${nonce} ${filler}`, cache_control: hour }], messages }),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  say(variant, { status: response.status, ms: Date.now() - started, usage: parsed?.usage ?? null, error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 400) });
};
const opened = { role: "user", content: [{ type: "text", text: "Reply with OK." }] };
const marked = randomUUID();
await effortTurn("effort_message_low", marked, [last("Reply with OK."), level("low")], "low");
await effortTurn("effort_message_raised", marked, [last("Reply with OK."), level("medium")], "low");
await effortTurn("effort_message_next_turn", marked, [opened, level("low"), { role: "assistant", content: "OK" }, last("Reply with OK again."), level("medium")], "low");
const whole = randomUUID();
await effortTurn("effort_request_low", whole, [last("Reply with OK.")], "low");
await effortTurn("effort_request_raised", whole, [last("Reply with OK.")], "medium");
for (const entry of entries) {
  if (entry.id === messagesModel || !(entry.native_endpoints ?? []).includes("/v1/messages")) continue;
  const started = Date.now();
  const response = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01", "anthropic-beta": "inline-tools-2026-09-15" },
    body: JSON.stringify({ model: entry.id, max_tokens: 64, stream: false, system: "probe", tools: [{ ...anchor, cache_control: undefined }, placeholder], messages: [{ role: "user", content: "Call probe_lookup with word set to sunflower." }, { role: "system", content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: lookup } }] }] }),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  say("append", [entry.id, { status: response.status, ms: Date.now() - started, called: (parsed?.content ?? []).filter((block) => block.type === "tool_use").map((block) => block.name), error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300) }]);
}
const puzzle = "How many positive integers n below 200 make n*n + n + 41 composite? Answer with one number.";
const levelBudgets = [2048, 16384];
const levelShapes = (entry) => {
  const levels = Array.isArray(entry.reasoning_levels) ? entry.reasoning_levels : [];
  if (levels.length === 0) return [];
  const chat = ["none", ...levels].map((level) => ["chat/completions", level, { reasoning_effort: level }]);
  if (!(entry.native_endpoints ?? []).includes("/v1/messages")) return chat;
  return [
    ["messages", "disabled", { thinking: { type: "disabled" } }],
    ...levelBudgets.map((budget) => ["messages", `budget_${budget}`, { thinking: { type: "enabled", budget_tokens: budget } }]),
    ...levels.map((level) => ["messages", level, { thinking: { type: "adaptive" }, output_config: { effort: level } }]),
    ...chat,
  ];
};
const askAtLevel = async (entry, [path, asked, extra]) => {
  const started = Date.now();
  const session = randomUUID();
  const headers = { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "x-magpie-session": session };
  try {
    const response = await fetch(`${base}/${path}`, {
      method: "POST",
      headers: { ...headers, ...(path === "messages" ? { "anthropic-version": "2023-06-01" } : {}) },
      body: JSON.stringify({ model: entry.id, max_tokens: 20000, stream: false, messages: [{ role: "user", content: puzzle }], ...extra }),
      signal: AbortSignal.timeout(180000),
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    const routed = await fetch(`${base}/magpie/route?session=${session}`, { headers }).then((answer) => answer.json()).catch(() => null);
    const message = parsed?.choices?.[0]?.message;
    const thought = message ? (message.reasoning_content ?? message.reasoning ?? "") : (parsed?.content ?? []).map((block) => block.thinking ?? "").join("");
    say("level", [entry.id, path, asked, { status: response.status, ms: Date.now() - started, output: parsed?.usage?.output_tokens ?? parsed?.usage?.completion_tokens ?? null, thoughtCharacters: thought.length, sentEffort: routed?.route?.effort ?? null, sentModel: routed?.route?.model ?? null, error: response.ok ? undefined : text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300) }]);
  } catch (error) {
    say("level", [entry.id, path, asked, { failed: error.name, ms: Date.now() - started }]);
  }
};
await Promise.all(entries.map(async (entry) => {
  for (const shape of levelShapes(entry)) await askAtLevel(entry, shape);
}));
' "$config" "$state_root/state/secrets" "$database" 2>&1 | sed -E 's/^([^O]|O[^P])/OPS_CACHE_PROBE_RAW &/' | cut -c1-3200
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == gateway-models ]]; then
  [[ -x "$node_bin" && -f "$database" ]] || refuse GATEWAY_MODELS_UNAVAILABLE "$node_bin or $database is missing" 70
  gateway_wanted=""
  IFS= read -r -t 2 gateway_wanted || true
  gateway_wanted="$(tr -s ' ,' '  ' <<< "$gateway_wanted" | sed -E 's/^ | $//g')"
  [[ -z "$gateway_wanted" || "$gateway_wanted" =~ ^[A-Za-z0-9][A-Za-z0-9._/:-]{0,127}(\ [A-Za-z0-9][A-Za-z0-9._/:-]{0,127}){0,19}$ ]] || refuse GATEWAY_MODELS_INPUT_INVALID "give nothing to look, or up to 20 model ids to offer, separated by spaces" 64
  gateway_bin="${HIMAWARI_OPS_MAGPIE:-$("$systemctl_bin" show magpie.service --no-pager -p ExecStart 2> /dev/null | grep -oE 'path=[^ ;]+' | head -1 | cut -d= -f2-)}"
  [[ -x "$gateway_bin" ]] || refuse GATEWAY_MODELS_UNAVAILABLE "magpie.service names no program that runs" 70
  gateway_user="$("$systemctl_bin" show magpie.service --no-pager -p User 2> /dev/null | sed -n 's/^User=//p' | head -1)"
  gateway_user="${gateway_user:-root}"
  gateway_home="${HIMAWARI_OPS_MAGPIE_HOME:-$(getent passwd "$gateway_user" | cut -d: -f6)}"
  [[ -z "$gateway_wanted" ]] || take_lock
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$gateway_home" "$runuser_bin" "$gateway_user" "$gateway_bin" "$gateway_wanted" <<'JS'
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const [database, home, runuser, user, magpie, wantedText] = process.argv.slice(2);
const say = (name, value) => console.log(`OPS_MODEL_GATEWAY ${name} ${typeof value === "string" ? value : JSON.stringify(value)}`);
const refuse = (code, detail) => {
  console.error(`OPS_REFUSED ${code}: ${detail}`);
  process.exit(70);
};
const chosen = new DatabaseSync(database, { readOnly: true }).prepare("SELECT model_ref FROM owner_preferences LIMIT 1").get()?.model_ref ?? "";
const named = /^magpie:([A-Za-z0-9._-]+)\//u.exec(chosen)?.[1];
const provider = named === "group" ? undefined : named;
const wanted = wantedText.split(" ").filter(Boolean);
if (!provider && wanted.length > 0) refuse("GATEWAY_MODELS_PROVIDER_UNKNOWN", "the model in use names no provider to offer more models from");
const providersFile = () => JSON.parse(readFileSync(`${home}/.config/magpie/providers.json`, "utf8")).providers;
const run = (...args) => {
  const child = spawnSync(runuser, ["-u", user, "--", "env", "-i", `HOME=${home}`, "PATH=/usr/bin:/bin", "DO_NOT_TRACK=1", "MAGPIE_NO_STATS=1", magpie, "provider", ...args], { encoding: "utf8", timeout: 120000 });
  if (child.status !== 0) refuse("GATEWAY_MODELS_COMMAND_FAILED", `magpie provider ${args[0]} exit=${child.status}`);
};
const read = () => {
  const entry = providersFile().find(({ id }) => id === provider);
  if (!entry) refuse("GATEWAY_MODELS_PROVIDER_UNKNOWN", "the gateway does not have the provider of the model in use");
  const listed = JSON.parse(readFileSync(`${home}/.cache/magpie/models/${provider}.json`, "utf8")).models.map(({ ID }) => ID);
  return { listed, offered: entry.models ?? listed, refreshEvery: entry.refreshEvery ?? null, autoInclude: entry.autoInclude ?? [] };
};
const report = (stage, { listed, offered, refreshEvery, autoInclude }) => {
  say(stage, { provider, offered, notOffered: listed.filter((id) => !offered.includes(id)), refreshEvery, autoInclude });
};
if (!provider) {
  say("no-provider-in-use", { providers: providersFile().map(({ id, models }) => ({ provider: id, offered: models ?? null })) });
  process.exit(0);
}
run("models", provider);
const before = read();
report("now", before);
if (wanted.length === 0) process.exit(0);
const unknown = wanted.filter((id) => !before.listed.includes(id));
if (unknown.length > 0) refuse("GATEWAY_MODELS_NOT_LISTED", `${provider} does not list ${unknown.join(" ")}`);
const expected = [...new Set([...before.offered, ...wanted])];
run("auto-include", provider, "*");
run("refresh-every", provider, "1d");
run("models", provider, ...expected);
const after = read();
report("changed", after);
const same = after.offered.length === expected.length && expected.every((id) => after.offered.includes(id));
if (!same || after.refreshEvery !== "1d" || after.autoInclude.join() !== "*") refuse("GATEWAY_MODELS_NOT_APPLIED", "the gateway's settings are not what was asked; see the line above");
JS
  ) || exit 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == magpie-update ]]; then
  [[ -x "$node_bin" && -f "$database" && -r "$config" ]] || refuse MAGPIE_UNAVAILABLE "$node_bin, $database or $config is missing" 70
  magpie_wanted=""
  IFS= read -r -t 2 magpie_wanted || true
  magpie_wanted="$(tr -d '[:space:]' <<< "$magpie_wanted")"
  [[ "$magpie_wanted" =~ ^(|now|back|auto-on|auto-off)$ ]] || refuse MAGPIE_INPUT_INVALID "give nothing to look, now to take the newest version, back to go back, auto-on or auto-off" 64
  [[ -z "$magpie_wanted" ]] || take_lock
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/magpie/host scripts/operations/heartbeat/himawari-outage-push.py "scripts/delivery-mode/instances/$instance.json" 2> /dev/null | tar -x -C "$work" 2> /dev/null || refuse MAGPIE_SCRIPT_MISSING "main in $mirror has no scripts/magpie/host" 70
  magpie_host="$work/scripts/magpie/host"
  case "$magpie_wanted" in
    auto-on) MAGPIE_UPDATE_SYSTEMCTL="$systemctl_bin" bash "$magpie_host/install-magpie-update.sh" install --instance "$work/scripts/delivery-mode/instances/$instance.json" --lock "${lock_file:-/var/lib/himawari-deploy/deploy.lock}" || refuse MAGPIE_AUTO_NOT_INSTALLED "see the line above" 70 ;;
    auto-off) MAGPIE_UPDATE_SYSTEMCTL="$systemctl_bin" bash "$magpie_host/install-magpie-update.sh" remove || refuse MAGPIE_AUTO_NOT_REMOVED "see the line above" 70 ;;
    *) (cd /tmp && HIMAWARI_OPS_DATABASE="$database" HIMAWARI_OPS_CONFIG="$config" HIMAWARI_OPS_STATE_ROOT="$state_root" "$node_bin" --no-warnings "$magpie_host/magpie-update.mjs" "$magpie_wanted") || exit $? ;;
  esac
  echo "OPS_MAGPIE_AUTO timer=$("$systemctl_bin" is-active magpie-update.timer 2>&1) push=$("$systemctl_bin" is-active magpie-update-push.path 2>&1) next=$("$systemctl_bin" show magpie-update.timer --no-pager -p NextElapseUSecRealtime --value 2> /dev/null)"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

judge_refs_of() {
  "$node_bin" --no-warnings -e '
const [judgments] = [JSON.parse(require("node:fs").readFileSync(0, "utf8"))].map((settings) => settings.runPolicy?.judgments ?? settings.configTargets?.judgments ?? {});
console.log(JSON.stringify([...new Set(Object.values(judgments).map(({ modelRef }) => modelRef))]));
'
}

ask_judges() {
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { readFileSync } from "node:fs";
const [configPath, secretDir, asked] = process.argv.slice(1);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const primary = (config.modelDescriptors ?? []).find(({ role, provider }) => role === "primary" && provider === "magpie");
const { ref, version } = (config.secretReferences ?? []).find((entry) => entry.ref === primary?.secretRef) ?? {};
if (!ref) { console.log("OPS_JUDGE magpie_missing"); process.exit(1); }
const key = readFileSync(`${secretDir}/${ref}.${version}`, "utf8").trim();
const base = primary.baseUrl.replace(/\/$/u, "");
const choices = ["yes", "no"];
let silent = 0;
for (const judge of JSON.parse(asked)) {
  let answered = false;
  for (let attempt = 1; attempt <= 3 && !answered; attempt += 1) {
    const started = Date.now();
    const seen = { attempt };
    try {
      const response = await fetch(`${base}/systemone`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: judge.replace(/^magpie:/u, ""), state: { weather: "clear day" }, questions: { probe: { type: "choice", instructions: "Is the sky blue on a clear day?", criteria: Object.fromEntries(choices.map((choice) => [choice, ""])) } } }),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await response.text();
      Object.assign(seen, { status: response.status });
      if (!response.ok) seen.error = text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300);
      const { choice, probabilities } = response.ok ? JSON.parse(text).answers.probe : {};
      answered = choices.includes(choice) && typeof probabilities?.[choice] === "number";
    } catch (error) {
      seen.error ??= error.name;
    }
    console.log(`OPS_JUDGE ${JSON.stringify([judge, { ...seen, answered, ms: Date.now() - started }])}`);
  }
  if (!answered) silent += 1;
}
process.exit(silent === 0 ? 0 : 1);
' "$config" "$state_root/state/secrets" "$1" 2>&1 | cut -c1-600
}

say_plan_usage() {
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { readFileSync } from "node:fs";
const [configPath, secretDir] = process.argv.slice(1);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const primary = config.modelDescriptors.find(({ role, provider }) => role === "primary" && provider === "magpie");
const { ref, version } = config.secretReferences.find((entry) => entry.ref === primary.secretRef);
const key = readFileSync(`${secretDir}/${ref}.${version}`, "utf8").trim();
let said;
try {
  const response = await fetch(`${primary.baseUrl.replace(/\/$/u, "")}/magpie/quotas`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  said = { status: response.status };
  const { data } = JSON.parse(await response.text());
  said.plans = data.map(({ provider, readAt, error, windows }) => ({ provider, readAt, failed: Boolean(error), windows: (windows ?? []).map(({ name, used, resetsAt }) => ({ name, used, resetsAt })) }));
} catch (error) {
  said = { ...said, failed: error.name };
}
console.log(`OPS_PLAN_USAGE ${JSON.stringify(said)}`);
' "$config" "$state_root/state/secrets" 2>&1 | cut -c1-1500
}

time_a_real_pick() {
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { readFileSync } from "node:fs";
const [configPath, secretDir, idleMs] = process.argv.slice(1);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const { recallPick } = config.runPolicy?.judgments ?? {};
if (!recallPick) process.exit(0);
const primary = config.modelDescriptors.find(({ role, provider }) => role === "primary" && provider === "magpie");
const { ref, version } = config.secretReferences.find((entry) => entry.ref === primary.secretRef);
const key = readFileSync(`${secretDir}/${ref}.${version}`, "utf8").trim();
const base = primary.baseUrl.replace(/\/$/u, "");
const TOGETHER = 5;
const PASSAGES = 20;
const wordy = (seed, characters) => Array.from({ length: Math.ceil(characters / 12) }, (_, at) => `第${seed}段第${at}句说了一件事。`).join("").slice(0, characters);
const rule = wordy(0, 1_100);
const bodyOf = (round, group) => {
  const ids = Array.from({ length: PASSAGES }, (_, at) => `t${group * PASSAGES + at}`);
  return JSON.stringify({
    model: recallPick.modelRef.replace(/^magpie:/u, ""),
    state: { rule, said: `第${round}次问：周末去哪玩？`, before: [], items: ids.map((id, at) => ({ id, date: "2026-12-01", lines: [{ from: wordy(at, 80) }, { from: wordy(at + round, 400) }] })) },
    questions: Object.fromEntries(ids.map((id) => [id, { type: "choice", instructions: `照规则判断 ${id} 这一条用不用得上。`, criteria: { yes: "", no: "" } }])),
  });
};
for (const [round, restMs] of [0, 0, 0, Number(idleMs)].entries()) {
  await new Promise((resolve) => setTimeout(resolve, restMs));
  const bodies = Array.from({ length: TOGETHER }, (_, group) => bodyOf(round, group));
  const started = Date.now();
  const each = await Promise.all(bodies.map(async (body) => {
    try {
      const response = await fetch(`${base}/systemone`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(20_000) });
      const { answers } = JSON.parse(await response.text());
      return { status: response.status, answered: Object.keys(answers ?? {}).length, ms: Date.now() - started };
    } catch (error) {
      return { status: error.name, answered: 0, ms: Date.now() - started };
    }
  }));
  console.log(`OPS_JUDGE_PICK ${JSON.stringify({ round, rested_ms: restMs, limit_ms: recallPick.timeoutMs, bytes: Buffer.byteLength(bodies[0]), ms: Math.max(...each.map(({ ms }) => ms)), each: each.map(({ status, answered, ms }) => [status, ms, answered]) })}`);
}
' "$config" "$state_root/state/secrets" "$judge_idle_ms" 2>&1 | cut -c1-600
}

if [[ "$action" == judge-check ]]; then
  [[ -x "$node_bin" ]] || refuse JUDGE_NODE_MISSING "$node_bin is not executable" 70
  refs="$(judge_refs_of < "$config")" || refuse JUDGE_CONFIG_UNREADABLE "$config could not be read" 70
  ask_judges "$refs" || refuse JUDGE_SILENT "a model that production asks to judge does not answer; see the OPS_JUDGE lines" 69
  say_plan_usage
  time_a_real_pick
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

reach_magpie() {
  magpie_bin="$("$systemctl_bin" show magpie.service --no-pager -p ExecStart 2> /dev/null | grep -oE 'path=[^ ;]+' | head -1 | cut -d= -f2)"
  magpie_user="$("$systemctl_bin" show magpie.service --no-pager -p User 2> /dev/null | sed -n 's/^User=//p' | head -1)"
  magpie_home="$(getent passwd "${magpie_user:-root}" | cut -d: -f6)"
  magpie_settings="$("$systemctl_bin" show magpie.service --no-pager -p Environment 2> /dev/null | grep -oE '(HOME|XDG_CONFIG_HOME)=[^ ]+')"
  [[ -x "$magpie_bin" && -n "$magpie_home" ]]
}

magpie() { "$runuser_bin" -u "${magpie_user:-root}" -- env -i "HOME=$magpie_home" $magpie_settings "$magpie_bin" "$@"; }

if [[ "$action" == cloud-voice-probe ]]; then
  [[ -n "$public_key" && -s "$public_key" ]] || refuse KEY_MISSING "HIMAWARI_OPS_PUBLIC_KEY must name the public key that seals the full diagnostics" 70
  [[ -x "$node_bin" && -r "$config" ]] || refuse CLOUD_VOICE_UNAVAILABLE "$node_bin or $config is missing" 70
  voice_script="$(git -C "$mirror" show main:scripts/operations/cloud-voice-probe.mjs 2> /dev/null)"
  [[ -n "$voice_script" ]] || refuse CLOUD_VOICE_SCRIPT_MISSING "main in $mirror has no scripts/operations/cloud-voice-probe.mjs" 70
  voice_provider="$("$node_bin" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).speech?.provider ?? ""' "$config")"
  if [[ -n "$voice_provider" ]] && reach_magpie; then
    voice_gateway="$(cd /tmp && "$runuser_bin" -u "${magpie_user:-root}" -- env -i "HOME=$magpie_home" $magpie_settings "$node_bin" --no-warnings -e '
const { readFileSync } = require("node:fs");
const file = `${process.env.XDG_CONFIG_HOME ?? `${process.env.HOME}/.config`}/magpie/providers.json`;
const host = (address) => (URL.canParse(address ?? "") ? new URL(address).host : null);
const listed = (JSON.parse(readFileSync(file, "utf8")).providers ?? []).map(({ id, preset, chat, anthropic, key, keys = [], ...rest }) => ({ id, preset: preset ?? null, host: host(chat ?? anthropic), keys: Math.max(keys.length, key ? 1 : 0), flags: Object.keys(rest).filter((name) => rest[name] === true) }));
for (const one of listed) console.log(`OPS_SPEECH gateway_provider ${JSON.stringify(one)}`);
if (!listed.some(({ id, keys }) => id === process.argv[1] && keys > 0)) console.log(`OPS_SPEECH gateway_lacks ${JSON.stringify({ provider: process.argv[1] })}`);
' "$voice_provider" 2> /dev/null)" || refuse CLOUD_VOICE_GATEWAY_UNREADABLE "the gateway's list of services could not be read" 70
    printf '%s\n' "$voice_gateway"
    if [[ "$voice_gateway" == *"OPS_SPEECH gateway_lacks "* ]]; then
      echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
      exit 0
    fi
  fi
  (cd /tmp && "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module - "$config" "$state_root/state/secrets" <<< "$voice_script") || refuse CLOUD_VOICE_SILENT "the voice did not say every sentence; see the lines above" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

try_connections() {
  "$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$node_bin" --no-warnings "$trial_program" try-connections --config "$2" --secret-dir "$state_root/state/secrets" 2>&1 \
    | grep -aE '^\{"step":"[a-z]+"|"code":"[A-Z0-9_]+"' | cut -c1-300 | sed "s/^/OPS_CONNECTION_TRIAL $1 /"
  return "${PIPESTATUS[0]}"
}

if [[ "$action" == connection-trial ]]; then
  [[ -x "$node_bin" && -r "$config" ]] || refuse CONNECTION_TRIAL_UNAVAILABLE "$node_bin or $config is missing" 70
  serving="$(serving_release)"
  serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
  trial_program="$(find "$serving" -maxdepth 7 -path '*/node_modules/@himawari-agent/agent-service/dist/main.js' 2> /dev/null | head -1)"
  [[ -n "$serving" && -n "$trial_program" && -e "$(dirname "$trial_program")/try-connections.js" ]] \
    || refuse RELEASE_LACKS_COMMAND "the serving release ${serving##*/} cannot try a connection yet; wait for the deploy that carries it" 70
  reach_magpie || refuse CONNECTION_TRIAL_MAGPIE_MISSING "magpie.service names no program that can run" 70
  take_lock
  work="$(mktemp -d)"
  trial_key="$state_root/state/secrets/connection-trial.v1"
  trap 'rm -rf "$work" "$trial_key"' EXIT
  git -C "$mirror" show main:scripts/operations/connection-trial.mjs > "$work/trial.mjs" 2> /dev/null && [[ -s "$work/trial.mjs" ]] \
    || refuse CONNECTION_TRIAL_SCRIPT_MISSING "main in $mirror has no scripts/operations/connection-trial.mjs" 70
  install -o "$service_account" -m 0600 /dev/null "$trial_key" || refuse CONNECTION_TRIAL_KEY_NOT_KEPT "no place for the key" 70
  magpie provider keys "$judge_plan" < /dev/null 2> /dev/null | awk 'NF {printf "%s", $1; exit}' > "$trial_key"
  [[ -s "$trial_key" ]] || refuse CONNECTION_TRIAL_KEY_MISSING "Magpie holds no key for $judge_plan" 70
  (cd /tmp && "$node_bin" --no-warnings "$work/trial.mjs" "$config" "$work/direct.json" connection-trial ${HIMAWARI_OPS_DIRECT_URL:-}) \
    || refuse CONNECTION_TRIAL_NOT_WRITTEN "the configuration without Magpie could not be written" 70
  chown -R "$service_account" "$work"
  try_connections direct "$work/direct.json" || refuse CONNECTION_TRIAL_FAILED "without Magpie something did not answer; the service still uses Magpie" 69
  rm -f "$trial_key"
  try_connections usual "$config" || refuse CONNECTION_TRIAL_USUAL_FAILED "the configuration in use did not answer everything" 69
  echo "OPS_CONNECTION_TRIAL_DONE the running service was not touched"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

judge_models() {
  local refs
  refs="$(git -C "$mirror" show "main:scripts/delivery-mode/instances/$instance.json" 2> /dev/null | judge_refs_of)" || refuse JUDGE_CONFIG_UNREADABLE "main in $mirror has no instance $instance" 70
  judge_asked="$refs"
  models="$(grep -oE "\"magpie:$judge_provider/[A-Za-z0-9._-]+\"" <<< "$refs" | sed -e 's|.*/||' -e 's|"$||' | paste -sd, -)"
  [[ -n "$models" ]] || refuse JUDGE_MODELS_MISSING "instance $instance asks no model of $judge_provider" 70
}

keys_of() { magpie provider keys "$1" < /dev/null 2> /dev/null | grep .; }
held() { keys_of "$1" | grep -c .; }
settle() { said="$(magpie provider "$@" < /dev/null 2>&1)" || refuse JUDGE_PROVIDER_NOT_SETTLED "$1 $judge_provider: $(tail -1 <<< "$said" | tr -cd '[:print:]' | cut -c1-200)" 70; }

if [[ "$action" == judge-install ]]; then
  [[ -x "$node_bin" ]] || refuse JUDGE_NODE_MISSING "$node_bin is not executable" 70
  judge_models
  reach_magpie || refuse JUDGE_MAGPIE_MISSING "magpie.service names no program that can run" 70
  [[ "$(held "$judge_plan")" != 0 ]] || refuse JUDGE_PLAN_KEY_MISSING "Magpie holds no key for $judge_plan" 70
  if magpie provider "$judge_provider" < /dev/null > /dev/null 2>&1; then
    echo "OPS_JUDGE_PROVIDER state=already_there"
  else
    settle add "$judge_provider" "decide=$judge_keyless_url" "models=$models"
    echo "OPS_JUDGE_PROVIDER state=added models=$models"
  fi
  if [[ "$(held "$judge_provider")" == 0 ]]; then
    magpie provider keys "$judge_plan" < /dev/null 2> /dev/null | magpie provider keys "$judge_provider" add - > /dev/null 2>&1 || refuse JUDGE_KEY_NOT_COPIED "the key of $judge_plan could not be given to $judge_provider" 70
  fi
  settle set "$judge_provider" "decide=$judge_url" "models=$models"
  echo "OPS_JUDGE_PROVIDER keys=$(held "$judge_provider")"
  ask_judges "$judge_asked" || refuse JUDGE_SILENT "a judge does not answer; see the OPS_JUDGE lines" 69
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == judge-keys ]]; then
  [[ -x "$node_bin" ]] || refuse JUDGE_NODE_MISSING "$node_bin is not executable" 70
  judge_keys_wanted=""
  IFS= read -r -t 2 judge_keys_wanted || true
  [[ "$judge_keys_wanted" =~ ^(|share|back)$ ]] || refuse JUDGE_KEYS_INPUT_INVALID "give nothing to look, share to give the judge every key of the plan, or back to undo the last share" 64
  reach_magpie || refuse JUDGE_MAGPIE_MISSING "magpie.service names no program that can run" 70
  judge_keys_before="$state_root/judge-keys-before"
  fingerprints() { local key; while IFS= read -r key; do printf '%s' "$key" | sha256sum | cut -d' ' -f1; done; }
  spread() {
    (cd /tmp && env -i "HOME=$magpie_home" $magpie_settings "$node_bin" --no-warnings -e '
const [ask, ...names] = process.argv.slice(1);
const file = `${process.env.XDG_CONFIG_HOME ?? `${process.env.HOME}/.config`}/magpie/providers.json`;
const { providers = [], groups = [] } = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
const setting = ({ id, routing, affinity }) => ({ id, routing: routing ?? "default", stays: affinity ?? "default" });
if (ask === "routing") console.log(providers.find(({ id }) => id === names[0])?.routing ?? "");
else console.log(`OPS_JUDGE_KEYS spread ${JSON.stringify({ providers: providers.filter(({ id }) => names.includes(id)).map(setting), groups: groups.map(setting) })}`);
' "$@" 2> /dev/null)
  }
  missing_keys() { keys_of "$judge_plan" | grep -Fxv -f <(keys_of "$judge_provider"); }
  count_keys() {
    echo "OPS_JUDGE_KEYS $1 $judge_plan=$(held "$judge_plan") $judge_provider=$(held "$judge_provider") missing=$(missing_keys | grep -c .)"
  }
  take_back() {
    local kept routing
    [[ -s "$judge_keys_before" ]] || refuse JUDGE_KEYS_NOTHING_TO_UNDO "no share was kept to go back to" 70
    kept="$(keys_of "$judge_provider" | while IFS= read -r key; do if grep -Fxq "$(fingerprints <<< "$key")" "$judge_keys_before"; then printf '%s\n' "$key"; fi; done)"
    [[ -n "$kept" ]] || refuse JUDGE_KEYS_NOTHING_TO_UNDO "$judge_provider holds none of the keys it had before" 70
    routing="$(spread routing "$judge_provider")"
    settle rm "$judge_provider"
    settle add "$judge_provider" "decide=$judge_keyless_url" "models=$models"
    magpie provider keys "$judge_provider" add - <<< "$kept" > /dev/null 2>&1 || refuse JUDGE_KEY_NOT_COPIED "$judge_provider has no key now; run judge-install" 70
    settle set "$judge_provider" "decide=$judge_url" "models=$models" ${routing:+"routing=$routing"}
    rm -f "$judge_keys_before"
  }
  count_keys now
  spread all "$judge_plan" "$judge_provider" || refuse JUDGE_KEYS_SPREAD_UNREADABLE "Magpie's settings could not be read" 70
  if [[ -n "$judge_keys_wanted" ]]; then
    judge_models
    [[ "$(held "$judge_provider")" != 0 ]] || refuse JUDGE_NOT_INSTALLED "$judge_provider holds no key; run judge-install" 70
    take_lock
    if [[ "$judge_keys_wanted" == back ]]; then
      take_back
      count_keys back
      ask_judges "$judge_asked" || refuse JUDGE_SILENT "a judge does not answer; see the OPS_JUDGE lines" 69
    elif [[ "$(missing_keys | grep -c .)" != 0 ]]; then
      (umask 077 && keys_of "$judge_provider" | fingerprints > "$judge_keys_before.new") && mv -f "$judge_keys_before.new" "$judge_keys_before" || refuse JUDGE_KEYS_NOT_REMEMBERED "$judge_keys_before could not be written" 70
      missing_keys | magpie provider keys "$judge_provider" add - > /dev/null 2>&1 || refuse JUDGE_KEY_NOT_COPIED "the keys of $judge_plan could not be given to $judge_provider" 70
      count_keys shared
      if ! ask_judges "$judge_asked"; then
        take_back
        count_keys back
        refuse JUDGE_SILENT "a judge stopped answering, so the keys were taken back" 69
      fi
    fi
  fi
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == release-record ]]; then
  [[ -x "$node_bin" ]] || refuse RELEASE_RECORD_NODE_MISSING "$node_bin is not executable" 70
  release_deploy_base="${HIMAWARI_OPS_DEPLOY_BASE:-}"
  [[ -n "$release_deploy_base" || -z "$lock_file" ]] || release_deploy_base="$(dirname "$lock_file")"
  [[ -n "$release_deploy_base" ]] || release_deploy_base=/var/lib/himawari-deploy
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  head -c "$((release_record_limit + 1))" > "$work/in"
  [[ "$(wc -c < "$work/in")" -le "$release_record_limit" ]] || refuse RELEASE_RECORD_TOO_LARGE "more than $release_record_limit bytes on standard input" 65
  if ! (cd /tmp && "$node_bin" --no-warnings - "$work/in" "$release_deploy_base" "$release_history_days" "$work" <<'JS'
const { execFileSync } = require("node:child_process");
const { readdirSync, readFileSync, writeFileSync } = require("node:fs");
const [input, deployBase, days, work] = process.argv.slice(2);
const fail = (code, detail) => {
  console.error(`RELEASE_RECORD_${code} ${detail}`);
  process.exit(65);
};
const lines = readFileSync(input, "utf8").split("\n").filter((line) => line.trim());
if (lines.length !== 1) fail("INVALID", `expected one line, got ${lines.length}`);
let record;
try {
  record = JSON.parse(lines[0]);
} catch {
  fail("INVALID", "not JSON");
}
const commit = /^[0-9a-f]{40}$/u;
const code = /^[A-Za-z0-9_-]{1,64}$/u;
const instant = (value) => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
const fields = {
  schema: (value) => value === "himawari-deploy-attempt.v1",
  run: (value) => typeof value === "string" && /^[0-9]{1,20}$/u.test(value),
  attempt: (value) => Number.isInteger(value) && value >= 1 && value <= 1000,
  trigger: (value) => value === "merge" || value === "manual",
  startedAt: instant,
  finishedAt: instant,
  conclusion: (value) => typeof value === "string" && code.test(value),
  commit: (value) => value === null || (typeof value === "string" && commit.test(value)),
  running: (value) => value === null || (typeof value === "string" && commit.test(value)),
  outcome: (value) => ["deployed", "skipped", "failed"].includes(value),
  reason: (value) => value === null || (typeof value === "string" && code.test(value)),
  production: (value) => ["changed", "unchanged", "restored", "unknown"].includes(value),
};
if (record === null || typeof record !== "object" || Array.isArray(record)) fail("INVALID", "not an object");
for (const key of Object.keys(record)) if (!(key in fields)) fail("INVALID", `unknown field ${key}`.slice(0, 120));
for (const [key, valid] of Object.entries(fields)) if (!valid(record[key])) fail("INVALID", `field ${key}`);
const attempt = Object.fromEntries(Object.keys(fields).map((key) => [key, record[key]]));
writeFileSync(`${work}/attempt`, `${JSON.stringify(attempt)}\n`);

const mirror = `${deployBase}/ops-mirror.git`;
const git = (...args) => execFileSync("git", ["-C", mirror, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
let head;
try {
  head = git("rev-parse", "main").trim();
} catch {
  fail("MIRROR_UNREADABLE", mirror);
}
const since = new Date(Date.now() - Number(days) * 86400000).toISOString();
const shipsNothing = /^(docs\/|clients\/|test\/|\.agents\/|\.claude\/|\.github\/|[^/]+\.md$)/u;
const commits = [];
for (const chunk of git("log", "--first-parent", "--diff-merges=first-parent", "--name-only", `--since=${since}`, "--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1d", "main").split("\x1e").slice(1)) {
  const [header, names = ""] = chunk.split("\x1d");
  const [sha, at, subject, body] = header.split("\x1f");
  const merged = /^Merge pull request \x23(\d+) /u.exec(subject);
  const squashed = /\(\x23(\d+)\)$/u.exec(subject);
  const firstBodyLine = body.split("\n").map((line) => line.trim()).find((line) => line);
  const title = ((merged ? firstBodyLine : subject) ?? subject).replace(/ \(\x23\d+\)$/u, "").slice(0, 200);
  const files = names.split("\n").map((name) => name.trim()).filter(Boolean);
  commits.push({
    sha,
    at: new Date(at).toISOString(),
    pr: merged ? Number(merged[1]) : squashed ? Number(squashed[1]) : null,
    title,
    deployable: files.some((name) => !shipsNothing.test(name)),
  });
}
commits.reverse();
const releases = {};
try {
  for (const name of readdirSync(`${deployBase}/production/release-commits`)) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}$/u.test(name)) continue;
    const recorded = readFileSync(`${deployBase}/production/release-commits/${name}`, "utf8").slice(0, 40);
    if (commit.test(recorded)) releases[name] = recorded;
  }
} catch {}
writeFileSync(`${work}/main`, `${JSON.stringify({ schema: "himawari-main-history.v1", generatedAt: new Date().toISOString(), since, head, commits, releases })}\n`);
console.log(`OPS_RELEASE_RECORDED run=${attempt.run} outcome=${attempt.outcome} reason=${attempt.reason ?? "none"} production=${attempt.production}`);
console.log(`OPS_RELEASE_MAIN head=${head} commits=${commits.length} deployable=${commits.filter((entry) => entry.deployable).length} releases=${Object.keys(releases).length}`);
JS
  ) 2> "$work/error"; then
    refuse RELEASE_RECORD_INVALID "$(grep -E '^RELEASE_RECORD_' "$work/error" | tail -1 | cut -c1-300)" 65
  fi
  install -d -o "$service_account" -m 700 "$release_history_dir" || refuse RELEASE_RECORD_DIRECTORY_FAILED "could not make $release_history_dir for $service_account" 70
  "$runuser_bin" -u "$service_account" -- flock "$release_history_dir/deploys.jsonl.lock" sh -c 'cat >> "$1"' sh "$release_history_dir/deploys.jsonl" < "$work/attempt" \
    || refuse RELEASE_RECORD_APPEND_FAILED "could not append to $release_history_dir/deploys.jsonl" 70
  "$runuser_bin" -u "$service_account" -- sh -c 'cat > "$1.new" && mv "$1.new" "$1"' sh "$release_history_dir/main.json" < "$work/main" \
    || refuse RELEASE_RECORD_MAIN_FAILED "could not write $release_history_dir/main.json" 70
  echo "OPS_RELEASE_DEPLOYS lines=$(wc -l < "$release_history_dir/deploys.jsonl" 2> /dev/null || echo unknown)"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == app-symbols ]]; then
  [[ -x "$node_bin" ]] || refuse APP_SYMBOLS_NODE_MISSING "$node_bin is not executable" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  head -c "$((app_symbols_limit + 1))" > "$work/in"
  [[ "$(wc -c < "$work/in")" -le "$app_symbols_limit" ]] || refuse APP_SYMBOLS_TOO_LARGE "more than $app_symbols_limit bytes on standard input" 65
  if ! uuid="$(cd /tmp && "$node_bin" --no-warnings - "$work/in" 2> "$work/error" <<'JS'
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const fail = (detail) => {
  console.error(`APP_SYMBOLS_INVALID ${detail}`);
  process.exit(65);
};
let table;
try {
  table = JSON.parse(gunzipSync(readFileSync(process.argv[2]), { maxOutputLength: 1 << 30 }).toString("utf8"));
} catch {
  fail("not gzipped JSON");
}
if (table === null || typeof table !== "object" || Array.isArray(table)) fail("not an object");
if (table.schema !== "himawari-app-symbols.v1") fail("schema");
if (typeof table.uuid !== "string" || !/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/u.test(table.uuid)) fail("uuid");
if (typeof table.binary !== "string" || table.binary.length < 1 || table.binary.length > 200) fail("binary");
const strings = (value, field) => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) fail(field);
  return value;
};
const words = (value, field) => {
  if (typeof value !== "string") fail(field);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length % 4 !== 0) fail(field);
  return Array.from({ length: bytes.length / 4 }, (_, index) => bytes.readUInt32LE(index * 4));
};
const names = strings(table.names, "names");
const files = strings(table.files, "files");
const starts = words(table.functions?.start, "functions.start");
const named = words(table.functions?.name, "functions.name");
const addresses = words(table.lines?.address, "lines.address");
const inFile = words(table.lines?.file, "lines.file");
const numbers = words(table.lines?.line, "lines.line");
if (named.length !== starts.length || inFile.length !== addresses.length || numbers.length !== addresses.length) fail("lengths");
if (named.some((index) => index >= names.length)) fail("functions.name");
if (inFile.some((index) => index >= files.length)) fail("lines.file");
console.error(`OPS_APP_SYMBOLS binary=${table.binary.replace(/[^A-Za-z0-9._-]/gu, "_")} functions=${starts.length} lines=${addresses.length}`);
console.log(table.uuid);
JS
  )"; then
    refuse APP_SYMBOLS_INVALID "$(grep -E '^APP_SYMBOLS_' "$work/error" | tail -1 | cut -c1-300)" 65
  fi
  grep -E '^OPS_APP_SYMBOLS ' "$work/error" | head -1 | sed "s/\$/ uuid=$uuid/"
  install -d -o "$service_account" -m 700 "$app_symbols_dir" || refuse APP_SYMBOLS_DIRECTORY_FAILED "could not make $app_symbols_dir for $service_account" 70
  "$runuser_bin" -u "$service_account" -- sh -c 'cat > "$1.new" && mv "$1.new" "$1"' sh "$app_symbols_dir/$uuid.json.gz" < "$work/in" \
    || refuse APP_SYMBOLS_WRITE_FAILED "could not write $app_symbols_dir/$uuid.json.gz" 70
  "$runuser_bin" -u "$service_account" -- sh -c 'ls -1t "$1"/*.json.gz | tail -n +"$(($2 + 1))" | xargs -r rm -f' sh "$app_symbols_dir" "$app_symbols_keep" \
    || refuse APP_SYMBOLS_PRUNE_FAILED "could not keep only the newest $app_symbols_keep tables" 70
  echo "OPS_APP_SYMBOLS_KEPT tables=$(ls -1 "$app_symbols_dir" 2> /dev/null | grep -c '\.json\.gz$')"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == eval-record-key ]]; then
  if [[ -s "$eval_record_key" ]]; then
    echo "OPS_EVAL_RECORD_KEY kept"
  else
    install -d -m 700 "$(dirname "$eval_record_key")" \
      && openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$eval_record_key.new" 2> /dev/null \
      && chmod 600 "$eval_record_key.new" \
      && mv "$eval_record_key.new" "$eval_record_key" \
      || refuse EVAL_RECORD_KEY_FAILED "could not create the private key at $eval_record_key" 70
    echo "OPS_EVAL_RECORD_KEY created"
  fi
  openssl pkey -in "$eval_record_key" -pubout 2> /dev/null | sed 's/^/OPS_EVAL_RECORD_PUBLIC /'
  [[ "${PIPESTATUS[0]}" -eq 0 ]] || refuse EVAL_RECORD_KEY_UNREADABLE "$eval_record_key is not a private key" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == eval-record ]]; then
  [[ -x "$node_bin" ]] || refuse EVAL_RECORD_NODE_MISSING "$node_bin is not executable" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/evals/round-transport.mjs scripts/evals/suites.mjs 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse EVAL_RECORD_SCRIPT_MISSING "main in $mirror has no scripts/evals/round-transport.mjs" 70
  head -c "$((eval_record_limit + 1))" > "$work/in"
  [[ "$(wc -c < "$work/in")" -le "$eval_record_limit" ]] || refuse EVAL_RECORD_TOO_LARGE "more than $eval_record_limit bytes on standard input" 65
  key_arguments=()
  [[ -s "$eval_record_key" ]] && key_arguments=(--key "$eval_record_key")
  if ! "$node_bin" "$work/scripts/evals/round-transport.mjs" open "${key_arguments[@]}" < "$work/in" > "$work/lines" 2> "$work/error"; then
    refuse EVAL_RECORD_INVALID "$(grep -E '^EVAL_RECORD_' "$work/error" | tail -1 | cut -c1-600)" 65
  fi
  install -d -o "$service_account" -m 700 "$(dirname "$eval_rounds")" || refuse EVAL_RECORD_DIRECTORY_FAILED "could not make $(dirname "$eval_rounds") for $service_account" 70
  "$runuser_bin" -u "$service_account" -- flock "$eval_rounds.lock" sh -c 'cat >> "$1"' sh "$eval_rounds" < "$work/lines" \
    || refuse EVAL_RECORD_APPEND_FAILED "could not append to $eval_rounds" 70
  "$node_bin" --input-type=module -e '
import { readFileSync } from "node:fs";
for (const line of readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)) {
  const round = JSON.parse(line);
  const questions = Array.isArray(round.questions) ? round.questions : [];
  console.log(`OPS_EVAL_RECORDED suite=${round.suite} commit=${round.commit} questions=${questions.length} failed=${questions.filter((question) => !question.ok).length} titled=${questions.filter((question) => question.title !== undefined).length} private=${round.private === true}`);
}
' "$work/lines"
  echo "OPS_EVAL_ROUNDS lines=$(wc -l < "$eval_rounds" 2> /dev/null || echo unknown)"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

load_sealed_list() {
  local prefix="$1" command="$2" outcome status code serving serving_path admin_cli_dist
  [[ -x "$node_bin" ]] || refuse "${prefix}_NODE_MISSING" "$node_bin is not executable" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  head -c "$((eval_record_limit + 1))" > "$work/in"
  grep -q '[^[:space:]]' "$work/in" || return 0
  [[ "$(wc -c < "$work/in")" -le "$eval_record_limit" ]] || refuse "${prefix}_TOO_LARGE" "more than $eval_record_limit bytes on standard input" 65
  git -C "$mirror" show main:scripts/operations/real-jobs-transport.mjs > "$work/transport.mjs" 2> /dev/null && [[ -s "$work/transport.mjs" ]] \
    || refuse "${prefix}_SCRIPT_MISSING" "main in $mirror has no scripts/operations/real-jobs-transport.mjs" 70
  serving="$(serving_release)"
  [[ -n "$serving" && -x "$serving/bin/himawari" ]] || refuse "${prefix}_RELEASE_UNKNOWN" "$unit_path names no release with bin/himawari under $install_root/releases" 70
  serving_path="$(grep -oE '^Environment=PATH=[^ ]+' "$unit_path" | head -1 | cut -d= -f3-)"
  admin_cli_dist="$(find "$serving" -maxdepth 6 -type d -path '*/node_modules/@himawari-agent/admin-cli/dist' 2> /dev/null | head -1)"
  [[ -n "$admin_cli_dist" ]] && grep -rqF -- "\"$command\"" "$admin_cli_dist" \
    || refuse RELEASE_LACKS_COMMAND "the serving release ${serving##*/} has no data $command yet; the ops script comes from main but the command runs from the serving release, so wait for the deploy that carries it" 70
  outcome="$("$node_bin" "$work/transport.mjs" open "$eval_record_key" < "$work/in" 2> /dev/null \
    | "$runuser_bin" -u "$service_account" -- env -i "PATH=$serving_path" "$serving/bin/himawari" data "$command" --live --config "$config" --secret-dir "$state_root/state/secrets" --operator "$action" 2>&1)"
  status=$?
  if [[ "$status" -ne 0 ]]; then
    code="$(printf '%s' "$outcome" | grep -oE '"error":\{"code":"[A-Z][A-Z0-9_]{0,63}"' | tail -1 | cut -d'"' -f6)"
    refuse "${prefix}_LOAD_FAILED" "the list was not loaded code=${code:-none}" 70
  fi
  echo "OPS_${prefix}_LOADED $(printf '%s' "$outcome" | tail -1 | grep -oE '"counts":\{[^}]*\}')"
}

if [[ "$action" == memory-corrections ]]; then
  load_sealed_list MEMORY_CORRECTIONS load-memory-corrections
  if [[ -e "$(dirname "$eval_rounds")/memory-corrections.sealed.json" ]]; then echo "OPS_MEMORY_CORRECTIONS_LIST waiting"; else echo "OPS_MEMORY_CORRECTIONS_LIST none"; fi
  "$journalctl_bin" -u "$unit" --since "2 days ago" --no-pager -q -o cat 2> /dev/null | grep -F '"event":"memory-corrections.' \
    | sed -nE 's/.*("timestamp":"[^"]+").*("event":"memory-corrections\.[a-z]+")(.*)/\1 \2 \3/p' | grep -oE '"timestamp":"[^"]*"|"event":"[a-z.-]+"|"(undone|skipped|reworded|changedSince)":[0-9]+|"code":"[A-Z0-9_]+"' \
    | awk '/^"timestamp"/ && line != "" {print "OPS_MEMORY_CORRECTIONS_EVENT " line; line = ""} {line = line $0 " "} END {if (line != "") print "OPS_MEMORY_CORRECTIONS_EVENT " line}' | tail -20
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == real-jobs ]]; then
  load_sealed_list REAL_JOBS load-real-jobs
  if [[ -e "$(dirname "$eval_rounds")/real-jobs.sealed.json" ]]; then echo "OPS_REAL_JOBS_LIST waiting"; else echo "OPS_REAL_JOBS_LIST none"; fi
  "$journalctl_bin" -u "$unit" --since "2 days ago" --no-pager -q -o cat 2> /dev/null | grep -F '"event":"real-jobs.' \
    | grep -oE '"timestamp":"[^"]*"|"event":"real-jobs\.[a-z]+"|"job":"[a-z0-9-]+"|"(ok|jobs|spentMicros)":[0-9]+|"code":"[A-Z0-9_]+"' \
    | awk '/^"timestamp"/ && line != "" {print "OPS_REAL_JOBS_EVENT " line; line = ""} {line = line $0 " "} END {if (line != "") print "OPS_REAL_JOBS_EVENT " line}' | tail -80
  "$node_bin" --input-type=module -e '
import { existsSync, readFileSync } from "node:fs";
const file = process.argv[1];
for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []) {
  const { suite, recordedAt, commit, questions } = JSON.parse(line);
  if (suite !== "real-jobs") continue;
  console.log(`OPS_REAL_JOBS_ROUND ${JSON.stringify({ recordedAt, commit, questions: questions.map(({ id, ok, usd, ms, held }) => ({ id, ok, usd, ms, held: held.length })) })}`);
}
' "$eval_rounds" || refuse REAL_JOBS_ROUNDS_UNREADABLE "$eval_rounds could not be read" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

computers_report() {
  service_line "$computers_unit"
  echo "OPS_COMPUTERS_UNIT_START $("$systemctl_bin" show "$computers_unit" --no-pager -p ExecStart 2>&1 | grep -oE 'path=[^ ;]+' | head -1)"
  if [[ -S "$computers_socket" ]]; then
    echo "OPS_COMPUTERS_SOCKET present group=$(stat -c %G "$computers_socket")"
  else
    echo "OPS_COMPUTERS_SOCKET missing $computers_socket"
  fi
  local runsc_version runtimes states
  runsc_version="$("$runsc_bin" --version 2>/dev/null | head -1)"
  echo "OPS_COMPUTERS_RUNSC ${runsc_version:-unavailable $runsc_bin}"
  if runtimes="$("$docker_bin" info --format '{{json .Runtimes}}' 2>/dev/null)"; then
    echo "OPS_COMPUTERS_DOCKER_RUNTIMES $(printf '%s' "$runtimes" | grep -oE '"[a-z0-9._-]+":\{' | tr -d '"{:' | sort | tr '\n' ' ')"
  else
    echo "OPS_COMPUTERS_DOCKER_RUNTIMES unavailable $docker_bin"
  fi
  if states="$("$docker_bin" ps -a --filter label=io.himawari.computer --format '{{.State}}' 2>/dev/null)"; then
    echo "OPS_COMPUTERS_CONTAINERS $(printf '%s\n' "$states" | grep -v '^$' | sort | uniq -c | awk '{print $2 "=" $1}' | tr '\n' ' ')"
  else
    echo "OPS_COMPUTERS_CONTAINERS unavailable $docker_bin"
  fi
  if [[ -x "$node_bin" ]]; then
    (cd /tmp && "$node_bin" --no-warnings - "$config" "$computers_config" <<'JS'
const { readFileSync } = require("node:fs");
const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { error: error.code ?? error.message };
  }
};
const main = read(process.argv[2]);
const policy = main.runPolicy ?? {};
console.log(`OPS_COMPUTERS_RUN_POLICY ${JSON.stringify(main.error ? { error: main.error } : { coding: Boolean(policy.coding), userComputers: policy.userComputers ?? null, browser: policy.browser ?? null })}`);
const computers = read(process.argv[3]);
console.log(`OPS_COMPUTERS_CONFIG ${JSON.stringify(computers.error ? { error: computers.error } : { schemaVersion: computers.schemaVersion ?? null, image: computers.image ?? null, runtime: computers.runtime ?? null, resources: computers.resources ?? null, disk: computers.disk ?? null, idle: computers.idle ?? null })}`);
if (typeof computers.stateDirectory === "string") {
  const { existsSync, readdirSync, statSync } = require("node:fs");
  const path = require("node:path");
  const root = path.join(computers.stateDirectory, "computers");
  let keys = [];
  try {
    keys = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch (error) {
    console.log(`OPS_COMPUTERS_BROWSER_DATA unavailable ${error.code ?? error.message}`);
  }
  const reserved = (folder) => {
    try {
      const top = statSync(folder);
      return { uid: top.uid, mode: (top.mode & 0o7777).toString(8), entries: readdirSync(folder).filter((name) => name.startsWith(".himawari-")).map((name) => {
        const info = statSync(path.join(folder, name));
        return { name, uid: info.uid, mode: (info.mode & 0o7777).toString(8) };
      }) };
    } catch (error) {
      return { error: error.code ?? error.message };
    }
  };
  for (const seedRoot of computers.hostPaths?.seedRoots ?? [])
    console.log(`OPS_COMPUTERS_SEED_RESERVED ${seedRoot} ${JSON.stringify(reserved(seedRoot))}`);
  for (const key of keys) {
    const home = path.join(root, key, "home");
    let mounted = null;
    try {
      mounted = statSync(home).dev !== statSync(path.dirname(home)).dev;
    } catch {}
    const data = path.join(home, ".himawari", "browser");
    console.log(`OPS_COMPUTERS_BROWSER_DATA ${key} ${JSON.stringify({ mounted, browserData: existsSync(data), profile: existsSync(path.join(data, "profile")) })}`);
    const megabytes = (bytes) => Math.round(bytes / 1048576);
    let image = null;
    try {
      const info = statSync(path.join(root, key, "disk.img"));
      image = { sizeMB: megabytes(info.size), allocatedMB: megabytes(info.blocks * 512) };
    } catch {}
    let used = null;
    if (mounted) {
      try {
        const fs = require("node:fs").statfsSync(home);
        used = { usedMB: megabytes((fs.blocks - fs.bfree) * fs.bsize), freeMB: megabytes(fs.bavail * fs.bsize) };
      } catch {}
    }
    const du = (folder) => {
      try {
        return Number(require("node:child_process").execFileSync("du", ["-sm", "--one-file-system", folder], { encoding: "utf8", timeout: 60000 }).split("\t")[0]);
      } catch {
        return null;
      }
    };
    console.log(`OPS_COMPUTERS_DISK ${key} ${JSON.stringify({ image, used, homeMB: du(home), workspaceMB: du(path.join(home, "workspace")), uploadsMB: du(path.join(home, "workspace", "uploads")), browserMB: du(data) })}`);
    console.log(`OPS_COMPUTERS_WORKSPACE_RESERVED ${key} ${JSON.stringify(reserved(path.join(home, "workspace")))}`);
    let log = null;
    try {
      const file = path.join(data, "daemon.log");
      const size = statSync(file).size;
      const handle = require("node:fs").openSync(file, "r");
      const length = Math.min(size, 262144);
      const buffer = Buffer.alloc(length);
      require("node:fs").readSync(handle, buffer, 0, length, size - length);
      require("node:fs").closeSync(handle);
      log = buffer.toString("utf8").split("\n").slice(1);
    } catch {}
    if (log === null) continue;
    const traceFields = ["at", "event", "action", "profile", "while", "waitedMs", "ranMs", "code", "step", "ms", "phase", "loadingMs", "pictures", "kilobytes", "backMs", "kilobytesPerSecond"];
    const moveFields = ["at", "event", "sites", "cookiesMissing", "storageMissing", "signedInAlready", "oldCopy"];
    const moves = [];
    const traces = [];
    const problems = {};
    for (const line of log) {
      let entry = null;
      try {
        entry = JSON.parse(line);
      } catch {}
      if (entry && typeof entry.event === "string") {
        if (entry.event === "browser.moved" || entry.event === "browser.move_failed")
          moves.push(Object.fromEntries(moveFields.filter((field) => entry[field] !== undefined).map((field) => [field, entry[field]])));
        traces.push(Object.fromEntries(traceFields.filter((field) => entry[field] !== undefined).map((field) => [field, entry[field]])));
        continue;
      }
      for (const token of line.match(/net::ERR_[A-Z_]+|Timeout \d+ms exceeded|has been closed|crash(?:ed)?|SIG[A-Z]+|E[A-Z]{3,}(?=[:\s])/g) ?? [])
        problems[token] = (problems[token] ?? 0) + 1;
    }
    const there = (name) => {
      try {
        return statSync(path.join(data, name)).isDirectory();
      } catch {
        return false;
      }
    };
    console.log(`OPS_COMPUTERS_BROWSER_MOVED ${key} ${JSON.stringify({ last: moves.at(-1) ?? null, oldProfile: there("public-kept"), oldProfileKept: there("public-kept.left") })}`);
    for (const entry of traces.slice(-120)) console.log(`OPS_COMPUTERS_BROWSER_TRACE ${key} ${JSON.stringify(entry)}`);
    console.log(`OPS_COMPUTERS_BROWSER_LOG_PROBLEMS ${key} ${JSON.stringify(problems)}`);
  }
}
JS
    ) 2>&1 | cut -c1-4000
  else
    echo "OPS_COMPUTERS_RUN_POLICY unavailable node=$node_bin"
  fi
  local events
  events="$("$journalctl_bin" -u "$computers_unit" --since "$window" --no-pager -q -o cat 2>/dev/null | grep -oE '"event":"[a-z_.]+"|"code":"[A-Z0-9_]+"' | sort | uniq -c | sort -rn | head -40 | awk '{print $2 "=" $1}' | tr '\n' ' ')"
  echo "OPS_COMPUTERS_JOURNAL_NAMES ${events:-none}"
}

computers_probe() {
  [[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin" 70
  [[ -S "$computers_socket" ]] || refuse COMPUTERS_SOCKET_MISSING "$computers_socket" 70
  echo "OPS_PROBE_HOST_INPUT_RULES $( (iptables -S INPUT 2>&1; ip6tables -S INPUT 2>&1) | tr '\n' ';' | cut -c1-900)"
  echo "OPS_PROBE_HOST_LISTEN $(ss -ltnH 2>&1 | awk '{print $4}' | grep -E '^(172|10|192)\.' | sort | tr '\n' ' ' | cut -c1-500)"
  echo "OPS_PROBE_HOST_NETWORKS $("$docker_bin" network ls --format '{{.Name}}:{{.Driver}}:{{.Internal}}' 2>&1 | grep -v '^none\|^host' | head -8 | tr '\n' ' ' | cut -c1-400)"
  echo "OPS_PROBE_HOST_DNS example.com=$(getent ahosts example.com 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' | cut -c1-300)"
  echo "OPS_PROBE_HOST_MTU $(ip -o link show 2>/dev/null | awk '{print $2 $5}' | grep -vE '^(lo|veth)' | head -12 | tr '\n' ' ' | cut -c1-400)"
  echo "OPS_PROBE_HOST_IPV6_ROUTE $(ip -6 route show default 2>/dev/null | head -2 | tr '\n' ';' | cut -c1-200)"
  local reach_host reach_big reach_ip
  reach_big="$(mktemp)"
  head -c 16384 /dev/zero > "$reach_big"
  echo "OPS_PROBE_HOST_MTU_PROBING $(sysctl -n net.ipv4.tcp_mtu_probing 2>&1 | head -1)"
  for reach_host in google.com www.google.com www.gstatic.com www.bing.com; do
    echo "OPS_PROBE_HOST_ORDER $reach_host $("$node_bin" -e 'require("node:dns").lookup(process.argv[1],{all:true,verbatim:true},(e,a)=>console.log(e?e.code:a.slice(0,4).map((x)=>x.address).join(",")))' "$reach_host" 2>&1 | cut -c1-300)"
    echo "OPS_PROBE_HOST_REACH $reach_host v4 $("$curl_bin" -4 -sS -m 20 -o /dev/null -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} code=%{http_code}' "https://$reach_host/" 2>&1 | tr '\n' ' ' | cut -c1-200)"
    echo "OPS_PROBE_HOST_REACH $reach_host v6 $("$curl_bin" -6 -sS -m 20 -o /dev/null -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} code=%{http_code}' "https://$reach_host/" 2>&1 | tr '\n' ' ' | cut -c1-200)"
    echo "OPS_PROBE_HOST_BIG_UPLOAD $reach_host $("$curl_bin" -4 -sS -m 20 -o /dev/null --data-binary @"$reach_big" -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} code=%{http_code}' "https://$reach_host/" 2>&1 | tr '\n' ' ' | cut -c1-200)"
    echo "OPS_PROBE_HOST_PQ_HELLO $reach_host $("$curl_bin" -4 -sS -m 20 -o /dev/null --curves X25519MLKEM768:X25519 -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} code=%{http_code}' "https://$reach_host/" 2>&1 | tr '\n' ' ' | cut -c1-200)"
    reach_ip="$(getent ahostsv4 "$reach_host" 2>/dev/null | awk 'NR==1 {print $1}')"
    if [[ -n "$reach_ip" ]]; then
      echo "OPS_PROBE_HOST_ROUTE $reach_host $(ip route get "$reach_ip" 2>&1 | head -1 | sed -E 's/ +/ /g' | cut -c1-200)"
      if command -v "$ping_bin" > /dev/null 2>&1; then
        echo "OPS_PROBE_HOST_PING_DF $reach_host 1472=$("$ping_bin" -4 -c 1 -W 2 -M do -s 1472 "$reach_ip" > /dev/null 2>&1 && echo ok || echo fail) 1400=$("$ping_bin" -4 -c 1 -W 2 -M do -s 1400 "$reach_ip" > /dev/null 2>&1 && echo ok || echo fail) 1200=$("$ping_bin" -4 -c 1 -W 2 -M do -s 1200 "$reach_ip" > /dev/null 2>&1 && echo ok || echo fail) 500=$("$ping_bin" -4 -c 1 -W 2 -M do -s 500 "$reach_ip" > /dev/null 2>&1 && echo ok || echo fail)"
      fi
    fi
  done
  rm -f "$reach_big"
  local probe_runtime="" candidate serving
  serving="$(serving_release)"
  if [[ -n "$serving" ]]; then
    candidate="$(find "$serving" -maxdepth 5 -type d -path '*/node_modules/@himawari-agent/agent-service' 2> /dev/null | head -1)"
    [[ -n "$candidate" ]] && probe_runtime="${candidate%/node_modules/@himawari-agent/agent-service}"
  fi
  [[ -n "$probe_runtime" ]] || for candidate in $("$docker_bin" ps --all --filter label=io.himawari.computer.runtime --format '{{.Label "io.himawari.computer.runtime"}}' 2>/dev/null); do
    [[ -d "$candidate" ]] && { probe_runtime="$candidate"; break; }
  done
  (cd /tmp && "$node_bin" --no-warnings - "$computers_socket" "$probe_deadline_ms" "$probe_runtime" <<'JS'
const { createConnection } = require("node:net");
const { randomBytes } = require("node:crypto");
const [socketPath, deadlineText, runtimeRoot] = process.argv.slice(2);
const deadlineMs = Number(deadlineText);
const owners = { a: "ops-probe-a", b: "ops-probe-b" };
const mark = `probe-${randomBytes(8).toString("hex")}`;
const call = (request) =>
  new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const chunks = [];
    socket.once("error", reject);
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      if (chunk.includes(10)) {
        socket.destroy();
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      }
    });
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  });
const exec = async (ownerId, argv, { stdin, allowedDomains = [], runtime, computer } = {}) => {
  const started = Date.now();
  const reply = await call({
    method: "exec",
    params: {
      ownerId,
      argv,
      ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString("base64") }),
      allowedDomains,
      ...(runtime ? { runtime } : {}),
      ...(computer ? { computer } : {}),
      deadlineAt: new Date(Date.now() + deadlineMs).toISOString(),
      maxOutputBytes: 1048576,
    },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!reply.ok) return { error: reply.error.code, detail: String(reply.error.detail ?? "").slice(0, 200), seconds };
  return {
    exitCode: reply.result.exitCode,
    stdout: Buffer.from(reply.result.stdout, "base64").toString("utf8"),
    stderr: Buffer.from(reply.result.stderr, "base64").toString("utf8"),
    seconds,
  };
};
let failed = 0;
const verdict = (name, pass, detail) => {
  if (!pass) failed += 1;
  console.log(`OPS_PROBE ${name} ${pass ? "PASS" : "FAIL"} ${JSON.stringify(detail)}`);
};
const chromiumExperiment = "const { chromium } = await import(process.env.PW_CORE ?? \"/opt/himawari-browser/node_modules/playwright-core/index.mjs\");\nconst { readFileSync, rmSync } = await import(\"node:fs\");\nconst raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || \"\";\nconst parsed = raw ? new URL(raw) : null;\nconst user = parsed ? decodeURIComponent(parsed.username) : \"\";\nconst secret = parsed ? decodeURIComponent(parsed.password) : \"\";\nconst proxy = parsed ? { server: `${parsed.protocol}//${parsed.host}`, ...(user ? { username: user } : {}), ...(secret ? { password: secret } : {}) } : undefined;\nconst variants = { default: [], small_hello: [\"--ssl-version-max=tls1.2\"], no_h2: [\"--disable-http2\"], plain_ua: [] };\nconst url = process.argv[2];\nfor (const name of process.argv[3].split(\",\")) {\n  const extra = variants[name];\n  const log = `/tmp/netlog-${name}.json`;\n  const started = Date.now();\n  let outcome;\n  let browser;\n  try {\n    browser = await chromium.launch({ headless: true, executablePath: process.env.HIMAWARI_BROWSER_EXECUTABLE || \"/usr/local/bin/himawari-chromium\", proxy, args: [\"--disable-dev-shm-usage\", `--log-net-log=${log}`, \"--net-log-capture-mode=Default\", ...extra] });\n    const agent = await (await browser.newPage()).evaluate(() => navigator.userAgent);\n    const page = await browser.newPage(name === \"plain_ua\" ? { userAgent: agent.replace(\"HeadlessChrome\", \"Chrome\") } : {});\n    const response = await page.goto(url, { waitUntil: \"commit\", timeout: 20000 });\n    outcome = `status=${response?.status()} ms=${Date.now() - started}`;\n  } catch (error) {\n    outcome = `error=${String(error?.message ?? error).split(\"\\n\")[0].slice(0, 120)} ms=${Date.now() - started}`;\n  }\n  await browser?.close().catch(() => {});\n  let summary = \"\";\n  try {\n    let text = readFileSync(log, \"utf8\").trim();\n    let data;\n    try { data = JSON.parse(text); } catch { data = JSON.parse(text.replace(/,\\s*$/, \"\") + \"]}\"); }\n    const types = Object.fromEntries(Object.entries(data.constants.logEventTypes).map(([k, v]) => [v, k]));\n    const errors = Object.fromEntries(Object.entries(data.constants.netError ?? {}).map(([k, v]) => [v, k]));\n    const stream = new Set();\n    const sockets = new Set();\n    const host = new URL(url).hostname;\n    for (const event of data.events ?? []) if (JSON.stringify(event.params ?? {}).includes(host)) stream.add(event.source.id);\n    for (const event of data.events ?? []) {\n      const id = event.params?.source_dependency?.id;\n      if (id !== undefined && stream.has(event.source.id)) sockets.add(id);\n    }\n    const base = Number(data.events?.[0]?.time ?? 0);\n    const steps = [];\n    for (const event of data.events ?? []) {\n      if (!stream.has(event.source.id) && !sockets.has(event.source.id)) continue;\n      const type = String(types[event.type] ?? event.type);\n      if (!/^(TCP_CONNECT$|HTTP_TRANSACTION_TUNNEL|HTTP_TRANSACTION_READ_(TUNNEL_RESPONSE_)?(RESPONSE_)?HEADERS|HTTP_TRANSACTION_SEND_REQUEST$|SSL_CONNECT$|SSL_HANDSHAKE_ERROR|HTTP2_SESSION_(SEND|RECV)_(HEADERS|GOAWAY|RST_STREAM|SETTINGS)|HTTP2_SESSION_CLOSE|HTTP2_SESSION_PING|SOCKET_BYTES_(SENT|RECEIVED)|SOCKET_CLOSED|FAILED)/.test(type)) continue;\n      const error = event.params?.net_error ?? event.params?.error_code;\n      const name = `${type.replace(\"HTTP_TRANSACTION_\", \"T_\").replace(\"HTTP2_SESSION_\", \"H2_\").replace(\"SOCKET_BYTES_\", \"B_\")}${event.phase === 1 ? \"+\" : event.phase === 2 ? \"-\" : \"\"}${error ? `(${errors[error] ?? error})` : \"\"}`;\n      const last = steps[steps.length - 1];\n      if (last?.name === name) { last.count += 1; last.bytes += event.params?.byte_count ?? 0; last.until = Number(event.time) - base; }\n      else steps.push({ name, count: 1, bytes: event.params?.byte_count ?? 0, at: Number(event.time) - base, until: null });\n    }\n    const shown = steps.map((step) => `${step.name}${step.count > 1 ? `x${step.count}` : \"\"}${step.bytes ? `=${step.bytes}B` : \"\"}@${step.at}${step.until === null ? \"\" : `..${step.until}`}`);\n    summary = shown.length > 60 ? [...shown.slice(0, 40), \"...\", ...shown.slice(-19)].join(\" \") : shown.join(\" \");\n  } catch (error) {\n    summary = `netlog_unreadable ${String(error?.message ?? error).slice(0, 80)}`;\n  }\n  rmSync(log, { force: true });\n  console.log(`${name} ${outcome} :: ${summary.slice(0, 2400)}`);\n}";
const runnerTiming = "const { execFileSync } = require(\"node:child_process\");\nconst fs = require(\"node:fs\");\nconst root = \"/opt/himawari/node_modules/@himawari-agent\";\nconst runner = `${root}/agent-service/dist/capability-programs/container-pi-main.js`;\nif (!fs.existsSync(runner)) { console.log(\"runner_missing\"); process.exit(0); }\nconst cache = \"/tmp/ops-probe-compile-cache\";\nconst time = (name, args, env = {}) => {\n  const started = Date.now();\n  let ending = \"\";\n  try { execFileSync(process.execPath, args, { env: { ...process.env, ...env }, stdio: \"ignore\", timeout: 60000 }); } catch (error) { ending = `_exit_${error.status ?? error.signal ?? error.code}`; }\n  return `${name}=${Date.now() - started}${ending}`;\n};\nfs.mkdirSync(\"/home/himawari/workspace\", { recursive: true });\nconst listing = JSON.stringify({ schemaVersion: \"pi-container-runner.v1\", tool: \"ls\", toolCallId: \"ops-probe\", hostId: \"ops-probe\", canonicalRootId: \"ops-probe\", workspace: \"/home/himawari/workspace\", grantRef: \"ops-probe\", grantRevision: 1, authorizationRef: \"ops-probe\", access: \"read\", expiresAt: new Date(Date.now() + 600000).toISOString(), maxOutputBytes: 65536, parametersJson: \"{}\" });\nconst results = [\n  time(\"node\", [\"-e\", \"0\"]),\n  time(\"runner_ls\", [runner], { HIMAWARI_TOOL_INPUT: listing }),\n  time(\"runner_ls\", [runner], { HIMAWARI_TOOL_INPUT: listing }),\n  time(\"runner_imports\", [runner], { HIMAWARI_TOOL_INPUT: \"{}\" }),\n  time(\"runner_imports\", [runner], { HIMAWARI_TOOL_INPUT: \"{}\" }),\n  time(\"runtime_pi_import\", [\"--input-type=module\", \"-e\", `await import(\"${root}/runtime-pi/dist/index.js\")`]),\n  time(\"runner_compile_cache_cold\", [runner], { HIMAWARI_TOOL_INPUT: \"{}\", NODE_COMPILE_CACHE: cache }),\n  time(\"runner_compile_cache_warm\", [runner], { HIMAWARI_TOOL_INPUT: \"{}\", NODE_COMPILE_CACHE: cache }),\n];\nlet files = 0;\nconst readStarted = Date.now();\nconst walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = `${dir}/${entry.name}`; if (entry.isDirectory()) walk(full); else if (entry.name.endsWith(\".js\") && files < 3000) { fs.readFileSync(full); files += 1; } } };\nwalk(\"/opt/himawari/node_modules\");\nresults.push(`read_${files}_js_files=${Date.now() - readStarted}`);\nfs.rmSync(cache, { recursive: true, force: true });\nconsole.log(results.join(\" \"));\n";
const main = async () => {
  const write = await exec(owners.a, ["sh", "-c", 'printf %s "$1" > "$HOME/ops-probe.txt" && cat "$HOME/ops-probe.txt"', "sh", mark]);
  verdict("computer_runs_commands", write.exitCode === 0 && write.stdout === mark, { exitCode: write.exitCode, error: write.error, detail: write.detail, seconds: write.seconds });
  const kernel = await exec(owners.a, ["sh", "-c", "dmesg 2>/dev/null | head -3; uname -r"]);
  verdict("computer_runs_under_gvisor", kernel.exitCode === 0 && /gVisor/i.test(kernel.stdout), { firstLine: (kernel.stdout || "").split("\n")[0], error: kernel.error });
  const again = await exec(owners.a, ["cat", "/home/himawari/ops-probe.txt"]);
  verdict("computer_keeps_files_between_calls", again.exitCode === 0 && again.stdout === mark, { exitCode: again.exitCode, error: again.error });
  const other = await exec(owners.b, ["sh", "-c", 'test ! -e "$HOME/ops-probe.txt" && ! grep -rqsF "$1" /home /workspace /tmp /root 2>/dev/null', "sh", mark]);
  verdict("other_user_cannot_see_files", other.exitCode === 0 && !String(other.stdout).includes(mark), { exitCode: other.exitCode, error: other.error, seconds: other.seconds });
  const direct = await exec(owners.a, ["sh", "-c", "curl -sS -m 15 -o /dev/null -w '%{http_code}' https://example.com/ 2>&1; echo; curl -sS -m 15 --noproxy '*' -o /dev/null -w '%{http_code}' https://example.com/ 2>&1"]);
  verdict("network_closed_without_allowed_sites", direct.exitCode !== undefined && !/(^|\n)200/.test(direct.stdout), { output: String(direct.stdout).replace(/\s+/g, " ").slice(0, 200), error: direct.error });
  const viaProxy = await exec(owners.a, ["sh", "-c", "curl -sS -m 20 -o /dev/null -w 'http=%{http_code}' http://example.com/ 2>&1; echo; curl -sS -m 20 -o /dev/null -w 'https=%{http_code}' https://example.com/ 2>&1"], { allowedDomains: ["example.com:80", "example.com:443"] });
  verdict("proxy_allows_listed_site", /http=200/.test(viaProxy.stdout) && /https=200/.test(viaProxy.stdout), { output: String(viaProxy.stdout).replace(/\s+/g, " ").slice(0, 300), error: viaProxy.error, detail: viaProxy.detail });
  for (const host of ["www.google.com", "www.gstatic.com", "www.bing.com"]) {
    const reach = await exec(owners.a, ["sh", "-c", `curl -sS -m 30 -o /dev/null -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} total=%{time_total} code=%{http_code}' https://${host}/ 2>&1`], { allowedDomains: [`${host}:443`] });
    console.log(`OPS_PROBE_PROXY_REACH ${host} ${String(reach.stdout ?? reach.error ?? "").replace(/\s+/g, " ").slice(0, 200)}`);
    const big = await exec(owners.a, ["sh", "-c", `head -c 16384 /dev/zero > /tmp/ops-big && curl -sS -m 30 -o /dev/null --data-binary @/tmp/ops-big -w 'connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} total=%{time_total} code=%{http_code}' https://${host}/ 2>&1`], { allowedDomains: [`${host}:443`] });
    console.log(`OPS_PROBE_PROXY_BIG_UPLOAD ${host} ${String(big.stdout ?? big.error ?? "").replace(/\s+/g, " ").slice(0, 200)}`);
  }
  for (const [url, variants] of [["https://www.google.com/", "default,small_hello,no_h2,plain_ua"], ["https://www.bing.com/", "default"]]) {
    const tried = await exec(owners.a, ["node", "--input-type=module", "-", url, variants], { stdin: chromiumExperiment, allowedDomains: [`${new URL(url).hostname}:443`] });
    for (const line of String(tried.stdout ?? "").trim().split("\n").filter(Boolean)) console.log(`OPS_PROBE_CHROMIUM ${new URL(url).hostname} ${line.slice(0, 2600)}`);
    if (!String(tried.stdout ?? "").trim()) console.log(`OPS_PROBE_CHROMIUM ${new URL(url).hostname} none ${JSON.stringify({ exitCode: tried.exitCode, error: tried.error, stderr: String(tried.stderr ?? "").slice(0, 400) })}`);
  }
  const pageSession = randomBytes(16).toString("hex");
  const openPage = (url) =>
    exec(owners.a, ["himawari-browser"], {
      stdin: JSON.stringify({ action: "open", url, session: pageSession, timeoutMs: 60000, navigationTimeoutMs: 60000, actionTimeoutMs: 5000, settleMs: 500, slowAfterMs: 8000, reopenAfterMs: 20000, giveUpAfterMs: 30000, maxTextChars: 2000 }),
      allowedDomains: ["*"],
      computer: "browser",
    }).then((result) => {
      if (result.error) return { ...result, response: null };
      try {
        return { ...result, response: JSON.parse(result.stdout) };
      } catch {
        return { ...result, response: null };
      }
    });
  const allowed = await openPage("https://example.com/");
  verdict("browser_opens_a_page", allowed.response?.ok === true && /Example Domain/.test(allowed.response?.page?.title ?? ""), { title: allowed.response?.page?.title, error: allowed.error ?? allowed.response?.error, blockedHosts: allowed.response?.blockedHosts, seconds: allowed.seconds });
  const anySite = await openPage("https://www.iana.org/");
  verdict("browser_opens_any_public_site", anySite.response?.ok === true && new URL(anySite.response?.page?.url ?? "http://invalid/").hostname.endsWith("iana.org"), { url: anySite.response?.page?.url, error: anySite.error ?? anySite.response?.error, blockedHosts: anySite.response?.blockedHosts, seconds: anySite.seconds });
  for (const url of ["https://google.com/", "https://www.google.com/", "https://www.bing.com/", "https://www.baidu.com/", "https://www.bilibili.com/"]) {
    const host = new URL(url).hostname;
    const opened = await openPage(url);
    verdict(`browser_opens ${host}`, opened.response?.ok === true, { url: opened.response?.page?.url, title: opened.response?.page?.title, error: opened.error ?? opened.response?.error, blockedHosts: opened.response?.blockedHosts, seconds: opened.seconds });
  }
  const watched = await (async () => {
    const view = { frames: 0, lastUrl: null, ended: null, ready: false };
    const socket = createConnection(socketPath);
    socket.on("error", () => undefined);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end < 0) break;
        let message = null;
        try {
          message = JSON.parse(buffer.slice(0, end));
        } catch {}
        buffer = buffer.slice(end + 1);
        if (message?.type === "ready") view.ready = true;
        if (message?.type === "end") view.ended = message.reason ?? "";
        if (message?.type === "frame") {
          view.frames += 1;
          view.lastUrl = message.url ?? null;
          socket.write(`${JSON.stringify({ type: "ack" })}\n`);
        }
      }
    });
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.write(`${JSON.stringify({ method: "live", params: { ownerId: owners.a, session: pageSession, maxWidth: 390, maxHeight: 844, quality: 50, controlLimitMs: 600000, controlWarnMs: 60000, maxFileBytes: 1 } })}\n`);
    const deadline = Date.now() + 20000;
    while (!view.ready && view.ended === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    const opened = await openPage("https://www.google.com/");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    socket.end();
    return { ...view, opened };
  })();
  verdict("browser_opens_while_watched", watched.ready && watched.ended === null && watched.opened.response?.ok === true && watched.frames > 0 && /google\./.test(watched.lastUrl ?? ""), { ready: watched.ready, ended: watched.ended, frames: watched.frames, lastUrl: watched.lastUrl, error: watched.opened.error ?? watched.opened.response?.error, seconds: watched.opened.seconds });
  const privateSite = await openPage("http://127.0.0.1/");
  verdict("browser_refuses_private_address", privateSite.response?.ok === false, { error: privateSite.error ?? privateSite.response?.error, url: privateSite.response?.page?.url });
  const anySiteForCommands = await exec(owners.a, ["true"], { allowedDomains: ["*"] });
  verdict("command_computer_refuses_any_site", anySiteForCommands.error === "COMPUTER_REQUEST_INVALID", { exitCode: anySiteForCommands.exitCode, error: anySiteForCommands.error });
  const apart = await exec(owners.a, ["sh", "-c", 'test ! -e "$HOME/.himawari/browser" && ! ls /home/himawari/.himawari/browser 2>/dev/null']);
  verdict("commands_cannot_see_browser_data", apart.exitCode === 0, { exitCode: apart.exitCode, error: apart.error });
  const shellInBrowser = await exec(owners.a, ["sh", "-c", "ls -a /home/himawari"], { computer: "browser" });
  verdict("browser_computer_runs_only_the_browser", shellInBrowser.error === "COMPUTER_REQUEST_INVALID", { exitCode: shellInBrowser.exitCode, error: shellInBrowser.error });
  const timings = [];
  for (const [label, argv] of [["true", ["true"]], ["true", ["true"]], ["true", ["true"]], ["node", ["node", "-e", "0"]], ["node", ["node", "-e", "0"]]]) {
    const timed = await exec(owners.a, argv);
    timings.push([label, Number(timed.seconds), timed.exitCode ?? timed.error ?? null]);
  }
  console.log(`OPS_PROBE_EXEC_SECONDS ${JSON.stringify(timings)}`);
  if (runtimeRoot) {
    const runner = await exec(owners.a, ["node", "-e", runnerTiming], { runtime: runtimeRoot });
    console.log(`OPS_PROBE_RUNNER_MS ${String(runner.stdout ?? "").trim().slice(0, 600) || JSON.stringify({ exitCode: runner.exitCode, error: runner.error, detail: runner.detail })}`);
  } else console.log("OPS_PROBE_RUNNER_MS no_runtime_label");
  console.log(`OPS_PROBE_RESULT failed=${failed}`);
  process.exitCode = failed === 0 ? 0 : 1;
};
main().catch((error) => {
  console.log(`OPS_PROBE_RESULT failed=crash ${JSON.stringify(String(error?.message ?? error).slice(0, 300))}`);
  process.exitCode = 1;
});
JS
  )
  local status=$? container step started
  container="$("$docker_bin" ps --latest --quiet --filter label=io.himawari.computer 2>/dev/null)"
  if [[ -n "$container" ]]; then
    for step in "container inspect $container" "network ls --quiet" "exec $container true" "exec $container true" "exec $container node -e 0"; do
      started="$(date +%s%N)"
      # shellcheck disable=SC2086
      "$docker_bin" $step >/dev/null 2>&1
      echo "OPS_PROBE_DOCKER_MS ${step%% *} ${step##* } $(( ($(date +%s%N) - started) / 1000000 ))"
    done
  fi
  return "$status"
}

draft_layer_inner() {
  cat <<'INNER'
set -u
export H=/home/himawari R=/var/lib/himawari-drafts
say() { echo "OPS_DRAFT $*"; }
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
clip() { tr '\n' ' ' | cut -c1-240; }
ns() {
  local upper="$1" script="$2"
  mkdir -p "$upper/upper" "$upper/work"
  unshare -Urm --propagation private bash -c '
    mount -t overlay overlay -o "lowerdir=$H,upperdir=$1/upper,workdir=$1/work" "$H" || exit 91
    mount -t tmpfs -o size=1m none "$R" || exit 92
    cd "$H" || exit 93
    exec setpriv --bounding-set -all --inh-caps -all --ambient-caps -all -- bash -c "$2"' ns "$upper" "$script"
}
view() { (cd "$H/project" && find . -mindepth 1 -printf '%P %y\n' | sort; find . -type f -print0 | sort -z | xargs -0 -r sha256sum) | sha256sum | cut -c1-16; }
seed() {
  rm -rf "$H/project"
  mkdir -p "$H/project/dir/sub"
  printf 'line1\nline2\n' > "$H/project/game.html"
  printf 'old\n' > "$H/project/old.html"
  printf 'keep\n' > "$H/project/keep.txt"
  printf 'x\n' > "$H/project/dir/sub/f"
}
say env "kernel=$(uname -r) id=$(id -u) unshare=$(command -v unshare) setpriv=$(command -v setpriv) nsenter=$(command -v nsenter)"
say gvisor "$(dmesg 2> /dev/null | head -1 | cut -c1-80)"
seed
python3 - <<'PY'
import os
root = "/home/himawari/bulk"
os.makedirs(root, exist_ok=True)
block = b"a" * 4096
for index in range(2000):
    with open(f"{root}/{index // 100}-{index}.txt", "wb") as handle:
        handle.write(block)
with open("/home/himawari/big.bin", "wb") as handle:
    handle.write(os.urandom(1 << 20) * 64)
PY
sync

mkdir -p "$R/direct/upper" "$R/direct/work" /tmp/direct
out="$(mount -t overlay overlay -o "lowerdir=$H,upperdir=$R/direct/upper,workdir=$R/direct/work" /tmp/direct 2>&1)"
say mount_without_namespace "exit=$? $(printf '%s' "$out" | clip)"

out="$(ns "$R/a" 'sed -i s/line2/LINE2/ project/game.html && rm project/old.html && printf new > project/new.txt && rm -r project/dir && echo ok' 2>&1)"
say draft_write "exit=$? $(printf '%s' "$out" | clip)"
merged="$(ns "$R/a" "$(declare -f view); view" 2> /dev/null)"
say draft_view "merged=$merged real=$(view)"
say real_untouched "game_has_line2=$(grep -c '^line2$' "$H/project/game.html") old_exists=$([[ -e "$H/project/old.html" ]] && echo yes || echo no) new_exists=$([[ -e "$H/project/new.txt" ]] && echo yes || echo no) dir_exists=$([[ -d "$H/project/dir" ]] && echo yes || echo no)"
out="$(ns "$R/a" 'grep -c LINE2 project/game.html; test -e project/old.html && echo old_visible || echo old_gone; cat project/new.txt; echo; test -d project/dir && echo dir_visible || echo dir_gone' 2>&1)"
say draft_next_command "$(printf '%s' "$out" | clip)"
python3 - "$R/a/upper" <<'PY'
import os, stat, sys
root = sys.argv[1]
for base, dirs, files in os.walk(root):
    for name in sorted(dirs + files):
        full = os.path.join(base, name)
        info = os.lstat(full)
        kind = "dir" if stat.S_ISDIR(info.st_mode) else "file" if stat.S_ISREG(info.st_mode) else f"char{os.major(info.st_rdev)}:{os.minor(info.st_rdev)}" if stat.S_ISCHR(info.st_mode) else oct(info.st_mode)
        try:
            names = sorted(os.listxattr(full, follow_symlinks=False))
        except OSError as error:
            names = [f"error:{error.errno}"]
        print(f"OPS_DRAFT upper_entry {os.path.relpath(full, root)} {kind} size={info.st_size} xattrs={','.join(names) or '-'}")
PY

out="$(ns "$R/b" 'umount /home/himawari 2>&1; echo "umount=$?"; ls /var/lib/himawari-drafts | wc -l; ls /proc/1/root/home/himawari > /dev/null 2>&1; echo "proc_root=$?"; unshare -Urm bash -c "umount /home/himawari 2>&1; echo nested_umount=\$?; umount /var/lib/himawari-drafts 2>&1; echo nested_umount_cover=\$?; ls /var/lib/himawari-drafts | wc -l"' 2>&1)"
say escape_attempts "$(printf '%s' "$out" | clip)"

python3 - "$R/a/upper" "$H" <<'PY'
import os, shutil, stat, sys
upper, lower = sys.argv[1], sys.argv[2]
def opaque(path):
    for name in ("trusted.overlay.opaque", "user.overlay.opaque"):
        try:
            if os.getxattr(path, name, follow_symlinks=False) == b"y":
                return True
        except OSError:
            pass
    return False
def whiteout(path, info):
    if stat.S_ISCHR(info.st_mode) and info.st_rdev == 0:
        return True
    for name in ("trusted.overlay.whiteout", "user.overlay.whiteout"):
        try:
            os.getxattr(path, name, follow_symlinks=False)
            return True
        except OSError:
            pass
    return False
def apply(source, target):
    for name in sorted(os.listdir(source)):
        here, there = os.path.join(source, name), os.path.join(target, name)
        info = os.lstat(here)
        if whiteout(here, info):
            if os.path.isdir(there) and not os.path.islink(there):
                shutil.rmtree(there)
            elif os.path.lexists(there):
                os.remove(there)
        elif stat.S_ISDIR(info.st_mode):
            if opaque(here) and os.path.lexists(there):
                shutil.rmtree(there) if os.path.isdir(there) else os.remove(there)
            os.makedirs(there, exist_ok=True)
            apply(here, there)
        else:
            if os.path.isdir(there) and not os.path.islink(there):
                shutil.rmtree(there)
            shutil.copy2(here, there, follow_symlinks=False)
apply(upper, lower)
PY
say commit "exit=$? merged_before=$merged real_after=$(view)"

seed
mkdir -p "$R/h/upper" "$R/h/work"
unshare -Urm --propagation private bash -c 'mount -t overlay overlay -o "lowerdir=$H,upperdir=$R/h/upper,workdir=$R/h/work" "$H" && exec sleep 120' &
holder=$!
sleep 1
printf 'changed\n' > "$H/project/keep.txt"
out="$(nsenter -t "$holder" -U -m --preserve-credentials cat "$H/project/keep.txt" 2>&1)"
say lower_change_seen_by_open_draft "$(printf '%s' "$out" | clip)"
out="$(unshare -Urm --propagation private bash -c 'mount -t overlay overlay -o "lowerdir=$H,upperdir=$R/h/upper,workdir=$R/h/work" /mnt 2>&1; echo same_upper_second_mount=$?' 2>&1)"
say same_upper_twice "$(printf '%s' "$out" | clip)"
kill "$holder" 2> /dev/null

total=0
for _ in 1 2 3 4 5; do started=$(now); bash -c true; total=$(( total + $(ms "$started") )); done
say time_plain_command_ms "$(( total / 5 ))"
total=0
for _ in 1 2 3 4 5; do started=$(now); ns "$R/t" true; total=$(( total + $(ms "$started") )); done
say time_draft_command_ms "$(( total / 5 ))"
started=$(now); cat "$H"/bulk/* > /dev/null; say time_read_2000_files_ms "plain=$(ms "$started")"
started=$(now); ns "$R/t" 'cat bulk/* > /dev/null'; say time_read_2000_files_ms "draft=$(ms "$started")"
started=$(now); mkdir -p "$H/w1" && for index in $(seq 500); do printf x > "$H/w1/$index"; done; say time_write_500_files_ms "plain=$(ms "$started")"
started=$(now); ns "$R/t" 'mkdir -p w2 && for index in $(seq 500); do printf x > w2/$index; done'; say time_write_500_files_ms "draft=$(ms "$started")"
started=$(now); printf x >> "$H/big.bin"; say time_append_64mb_file_ms "plain=$(ms "$started")"
started=$(now); ns "$R/t" 'printf x >> big.bin'; say time_append_64mb_file_ms "draft_copy_up=$(ms "$started")"
started=$(now); ns "$R/t" 'printf x >> big.bin'; say time_append_64mb_file_ms "draft_again=$(ms "$started")"
started=$(now); ns "$R/t" 'find . -type f | wc -l > /dev/null'; say time_list_tree_ms "draft=$(ms "$started")"
started=$(now); find "$H" -type f | wc -l > /dev/null; say time_list_tree_ms "plain=$(ms "$started")"

mkdir -p "$R/tmpfs"
out="$(unshare -Urm --propagation private bash -c 'mount -t tmpfs none /mnt && mkdir -p /mnt/upper /mnt/work && mount -t overlay overlay -o "lowerdir=$H,upperdir=/mnt/upper,workdir=/mnt/work" "$H" && cd "$H" && sed -i s/line1/LINE1/ project/game.html && grep -c LINE1 project/game.html' 2>&1)"
say tmpfs_upper_real_after "$(grep -c LINE1 "$H/project/game.html")"
say tmpfs_upper "$(printf '%s' "$out" | clip)"

ns "$R/p" 'printf kept > project/persist.txt' > /dev/null 2>&1
say before_restart "real_has_persist=$([[ -e "$H/project/persist.txt" ]] && echo yes || echo no)"
INNER
}

draft_layer_after_restart() {
  cat <<'INNER'
set -u
export H=/home/himawari R=/var/lib/himawari-drafts
out="$(unshare -Urm --propagation private bash -c 'mount -t overlay overlay -o "lowerdir=$H,upperdir=$R/p/upper,workdir=$R/p/work" "$H" && cat "$H/project/persist.txt"' 2>&1)"
echo "OPS_DRAFT after_restart draft=$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-120) real_has_persist=$([[ -e "$H/project/persist.txt" ]] && echo yes || echo no)"
INNER
}

draft_layer_cleanup() {
  [[ -n "${name:-}" ]] && "$docker_bin" rm -f "$name" > /dev/null 2>&1
  [[ -n "${scratch:-}" ]] || return 0
  "$umount_bin" "$scratch/disk/view" > /dev/null 2>&1
  "$umount_bin" "$scratch/disk" > /dev/null 2>&1
  rm -rf "$scratch"
}

draft_layer_variant() {
  local label="$1" status=0 host_upper started item
  shift
  echo "OPS_DRAFT_VARIANT $label"
  "$docker_bin" rm -f "$name" > /dev/null 2>&1
  rm -rf "$scratch/disk/home" "$scratch/disk/drafts" && mkdir -p "$scratch/disk/home" "$scratch/disk/drafts"
  "$docker_bin" run -d --name "$name" --runtime "$runtime" --network none --memory 1g --memory-swap 1g --cpus 1 --pids-limit 256 \
    --cap-drop ALL "${cap_args[@]}" "$@" \
    --mount "type=bind,source=$scratch/disk/home,target=/home/himawari" \
    --mount "type=bind,source=$scratch/disk/drafts,target=/var/lib/himawari-drafts" \
    --env HOME=/home/himawari --workdir /home/himawari --init "$image" sleep infinity > /dev/null \
    || refuse START_FAILED "could not start the probe computer" 70
  draft_layer_inner | "$docker_bin" exec -i "$name" bash -s 2>&1 | grep -E '^OPS_DRAFT ' | cut -c1-600
  status="${PIPESTATUS[1]}"
  host_upper="$(find "$scratch/disk/drafts/a/upper" -mindepth 1 -printf '%P %y %Y\n' 2> /dev/null | sort | tr '\n' ';' | cut -c1-600)"
  echo "OPS_DRAFT_HOST_UPPER ${host_upper:-empty}"
  started="$(date +%s%N)"
  "$docker_bin" restart -t 5 "$name" > /dev/null 2>&1
  echo "OPS_DRAFT_RESTART_MS $(( ($(date +%s%N) - started) / 1000000 ))"
  draft_layer_after_restart | "$docker_bin" exec -i "$name" bash -s 2>&1 | grep -E '^OPS_DRAFT ' | cut -c1-600
  for item in true true true; do
    started="$(date +%s%N)"
    "$docker_bin" exec "$name" true > /dev/null 2>&1
    echo "OPS_DRAFT_EXEC_MS plain $(( ($(date +%s%N) - started) / 1000000 ))"
  done
  for item in true true true; do
    started="$(date +%s%N)"
    "$docker_bin" exec "$name" unshare -Urm bash -c 'mkdir -p /var/lib/himawari-drafts/x/upper /var/lib/himawari-drafts/x/work && mount -t overlay overlay -o lowerdir=/home/himawari,upperdir=/var/lib/himawari-drafts/x/upper,workdir=/var/lib/himawari-drafts/x/work /home/himawari && true' > /dev/null 2>&1
    echo "OPS_DRAFT_EXEC_MS draft $(( ($(date +%s%N) - started) / 1000000 ))"
  done
  "$docker_bin" rm -f "$name" > /dev/null 2>&1
  return "$status"
}

draft_host_seed() {
  local home="$1"
  rm -rf "$home/project" "$home/bulk"
  mkdir -p "$home/project/dir/sub" "$home/bulk"
  printf 'line1\nline2\n' > "$home/project/game.html"
  printf 'old\n' > "$home/project/old.html"
  printf 'keep\n' > "$home/project/keep.txt"
  printf 'x\n' > "$home/project/dir/sub/f"
  python3 - "$home" "$draft_bulk_files" "$draft_big_mb" <<'PY'
import os, sys
root, files, megabytes = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
block = b"a" * 4096
for index in range(files):
    with open(f"{root}/bulk/{index // 100}-{index}.txt", "wb") as handle:
        handle.write(block)
with open(f"{root}/big.bin", "wb") as handle:
    handle.write(os.urandom(1 << 20) * megabytes)
PY
}

draft_host_view() {
  (cd "$1/project" && find . -mindepth 1 -printf '%P %y\n' | sort; find . -type f -print0 | sort -z | xargs -0 -r sha256sum) | sha256sum | cut -c1-16
}

draft_host_inner() {
  cat <<'INNER'
set -u
H=/home/himawari
say() { echo "OPS_DRAFT $*"; }
now() { date +%s%N; }
ms() { echo $(( ($(now) - $1) / 1000000 )); }
clip() { tr '\n' ' ' | cut -c1-240; }
cd "$H" || exit 93
out="$({ sed -i s/line2/LINE2/ project/game.html && rm project/old.html && printf new > project/new.txt && rm -r project/dir && mv project/keep.txt project/kept.txt && echo ok; } 2>&1)"
say draft_write "exit=$? $(printf '%s' "$out" | clip)"
out="$(grep -c LINE2 project/game.html; test -e project/old.html && echo old_visible || echo old_gone; cat project/new.txt; echo; test -d project/dir && echo dir_visible || echo dir_gone; ls project | tr '\n' ,)"
say draft_next_command "$(printf '%s' "$out" | clip)"
out="$(umount "$H" 2>&1; echo "umount=$?"; mount -t tmpfs none /mnt 2>&1; echo "mount=$?"; ls /proc/1/root/ > /dev/null 2>&1; echo "proc_root=$?")"
say escape_attempts "$(printf '%s' "$out" | clip)"
total=0
for _ in 1 2 3 4 5; do started=$(now); bash -c true; total=$(( total + $(ms "$started") )); done
say time_command_ms "$(( total / 5 ))"
started=$(now); cat bulk/* > /dev/null; say time_read_2000_files_ms "draft=$(ms "$started")"
started=$(now); mkdir -p w2 && for index in $(seq 500); do printf x > w2/$index; done; say time_write_500_files_ms "draft=$(ms "$started")"
started=$(now); printf x >> big.bin; say time_append_64mb_file_ms "draft_copy_up=$(ms "$started")"
started=$(now); printf x >> big.bin; say time_append_64mb_file_ms "draft_again=$(ms "$started")"
started=$(now); find . -type f | wc -l > /dev/null; say time_list_tree_ms "draft=$(ms "$started")"
INNER
}

draft_host_commit() {
  python3 - "$1" "$2" <<'PY'
import os, shutil, stat, sys
upper, lower = sys.argv[1], sys.argv[2]
def opaque(path):
    try:
        return os.getxattr(path, "trusted.overlay.opaque", follow_symlinks=False) == b"y"
    except OSError:
        return False
def apply(source, target):
    for name in sorted(os.listdir(source)):
        here, there = os.path.join(source, name), os.path.join(target, name)
        info = os.lstat(here)
        if stat.S_ISCHR(info.st_mode) and info.st_rdev == 0:
            if os.path.isdir(there) and not os.path.islink(there):
                shutil.rmtree(there)
            elif os.path.lexists(there):
                os.remove(there)
        elif stat.S_ISDIR(info.st_mode):
            if opaque(here) and os.path.lexists(there):
                shutil.rmtree(there) if os.path.isdir(there) else os.remove(there)
            os.makedirs(there, exist_ok=True)
            apply(here, there)
        else:
            if os.path.isdir(there) and not os.path.islink(there):
                shutil.rmtree(there)
            shutil.copy2(here, there, follow_symlinks=False)
apply(upper, lower)
PY
}

draft_host_overlay_variant() {
  local home="$scratch/disk/home" drafts="$scratch/disk/drafts" view="$scratch/disk/view" started merged status=0 item
  echo "OPS_DRAFT_VARIANT host_overlay"
  "$docker_bin" rm -f "$name" > /dev/null 2>&1
  rm -rf "$home" "$drafts" && mkdir -p "$home" "$drafts/h/upper" "$drafts/h/work" "$view"
  draft_host_seed "$home"
  sync
  local before
  before="$(draft_host_view "$home")"
  "$mount_bin" -t overlay overlay -o "lowerdir=$home,upperdir=$drafts/h/upper,workdir=$drafts/h/work" "$view" \
    || { echo "OPS_DRAFT host_mount failed"; return 1; }
  started="$(date +%s%N)"
  "$docker_bin" run -d --name "$name" --runtime "$runtime" --network none --memory 1g --memory-swap 1g --cpus 1 --pids-limit 256 \
    --cap-drop ALL "${cap_args[@]}" "${security_args[@]}" \
    --mount "type=bind,source=$view,target=/home/himawari" \
    --env HOME=/home/himawari --workdir /home/himawari --init "$image" sleep infinity > /dev/null \
    || refuse START_FAILED "could not start the probe computer" 70
  "$docker_bin" exec "$name" true > /dev/null 2>&1
  echo "OPS_DRAFT_START_MS $(( ($(date +%s%N) - started) / 1000000 ))"
  draft_host_inner | "$docker_bin" exec -i "$name" bash -s 2>&1 | grep -E '^OPS_DRAFT ' | cut -c1-600
  status="${PIPESTATUS[1]}"
  merged="$(draft_host_view "$view")"
  echo "OPS_DRAFT draft_view merged=$merged real=$(draft_host_view "$home") real_before=$before"
  echo "OPS_DRAFT real_untouched game_has_line2=$(grep -c '^line2$' "$home/project/game.html") old_exists=$([[ -e "$home/project/old.html" ]] && echo yes || echo no) new_exists=$([[ -e "$home/project/new.txt" ]] && echo yes || echo no) dir_exists=$([[ -d "$home/project/dir" ]] && echo yes || echo no) big_bytes=$(stat -c %s "$home/big.bin")"
  find "$drafts/h/upper/project" -mindepth 1 -printf 'OPS_DRAFT upper_entry %P %y %s\n' 2> /dev/null | sort | head -20
  printf 'changed\n' > "$home/project/keep.txt" 2> /dev/null
  echo "OPS_DRAFT lower_change_seen_by_open_draft $("$docker_bin" exec "$name" bash -c 'ls /home/himawari/project | tr "\n" ,; cat /home/himawari/project/kept.txt 2>&1' 2>&1 | tr '\n' ' ' | cut -c1-200)"
  printf 'keep\n' > "$home/project/keep.txt"
  "$docker_bin" rm -f "$name" > /dev/null 2>&1
  "$umount_bin" "$view" || echo "OPS_DRAFT host_umount failed"
  started="$(date +%s%N)"
  draft_host_commit "$drafts/h/upper" "$home"
  echo "OPS_DRAFT commit exit=$? ms=$(( ($(date +%s%N) - started) / 1000000 )) merged_before=$merged real_after=$(draft_host_view "$home")"
  for item in true true true; do
    rm -rf "$drafts/r" && mkdir -p "$drafts/r/upper" "$drafts/r/work"
    started="$(date +%s%N)"
    "$mount_bin" -t overlay overlay -o "lowerdir=$home,upperdir=$drafts/r/upper,workdir=$drafts/r/work" "$view" \
      && "$docker_bin" run -d --name "$name" --runtime "$runtime" --network none --memory 1g --memory-swap 1g --cpus 1 --pids-limit 256 \
        --cap-drop ALL "${cap_args[@]}" "${security_args[@]}" --mount "type=bind,source=$view,target=/home/himawari" \
        --init "$image" sleep infinity > /dev/null 2>&1 \
      && "$docker_bin" exec "$name" true > /dev/null 2>&1
    echo "OPS_DRAFT_EXEC_MS new_round $(( ($(date +%s%N) - started) / 1000000 ))"
    "$docker_bin" rm -f "$name" > /dev/null 2>&1
    "$umount_bin" "$view" > /dev/null 2>&1
  done
  return "$status"
}

draft_layer_probe() {
  local source settings runtime image caps security status=0
  source="$("$docker_bin" ps --all --filter label=io.himawari.computer --format '{{.Names}}' 2> /dev/null | head -1)"
  [[ -n "$source" ]] || refuse NO_COMPUTER "no Himawari computer container exists to copy its runtime, image and limits from" 70
  settings="$("$docker_bin" inspect --format '{{.HostConfig.Runtime}}|{{.Config.Image}}|{{join .HostConfig.CapAdd ","}}|{{join .HostConfig.SecurityOpt ","}}' "$source" 2> /dev/null)" \
    || refuse INSPECT_FAILED "docker inspect $source failed" 70
  IFS='|' read -r runtime image caps security <<< "$settings"
  [[ -n "$runtime" && -n "$image" ]] || refuse INSPECT_FAILED "runtime or image missing on $source" 70
  echo "OPS_DRAFT_SOURCE runtime=$runtime caps=$caps security=$security runsc=$("$runsc_bin" --version 2> /dev/null | head -1)"
  scratch="$(mktemp -d "${draft_probe_root}/himawari-draft-probe.XXXXXX")" || refuse SCRATCH_FAILED "$draft_probe_root" 70
  name="himawari-draft-probe-${scratch##*.}"
  trap draft_layer_cleanup EXIT
  truncate -s 1G "$scratch/disk.img" && "$mkfs_bin" -q -F -m 0 "$scratch/disk.img" && mkdir -p "$scratch/disk" \
    && "$mount_bin" -o loop,nosuid,nodev "$scratch/disk.img" "$scratch/disk" && mkdir -p "$scratch/disk/home" "$scratch/disk/drafts" \
    || refuse SCRATCH_FAILED "could not make the scratch disk" 70
  echo "OPS_DRAFT_HOST_FS $(stat -f -c %T "$scratch/disk" 2> /dev/null)"
  local cap_args=() security_args=() items=() item
  IFS=',' read -ra items <<< "$caps"
  for item in "${items[@]}"; do [[ -n "$item" ]] && cap_args+=(--cap-add "$item"); done
  IFS=',' read -ra items <<< "$security"
  for item in "${items[@]}"; do [[ -n "$item" ]] && security_args+=(--security-opt "$item"); done
  draft_layer_variant setfcap_seccomp_unconfined "${security_args[@]}" --security-opt seccomp=unconfined --cap-add SETFCAP || status=$?
  draft_host_overlay_variant || status=$?
  draft_layer_cleanup
  trap - EXIT
  return "$status"
}

project_computers_probe() {
  [[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin" 70
  [[ -S "$computers_socket" ]] || refuse COMPUTERS_SOCKET_MISSING "$computers_socket" 70
  local host_address
  host_address="$(ip -4 route get 1.1.1.1 2> /dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)"
  (cd /tmp && "$node_bin" --no-warnings - "$computers_socket" "$probe_deadline_ms" "${host_address:-127.0.0.1}" <<'JS'
const { createConnection } = require("node:net");
const [socketPath, deadlineText, hostAddress] = process.argv.slice(2);
const deadlineMs = Number(deadlineText);
const ownerId = "ops-probe-project";
const project = "ops-probe";
const call = (request) =>
  new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let text = "";
    socket.once("error", reject);
    socket.on("data", (chunk) => {
      text += chunk;
      if (!text.includes("\n")) return;
      socket.destroy();
      resolve(JSON.parse(text));
    });
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  });
const throughDoor = (line, port) =>
  new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let text = "";
    let asked = false;
    socket.setTimeout(20_000, () => socket.destroy());
    socket.once("error", reject);
    socket.once("close", () => resolve(text));
    socket.on("data", (chunk) => {
      text += chunk;
      if (asked || !text.includes("\n")) return;
      asked = true;
      if (JSON.parse(text.slice(0, text.indexOf("\n"))).ok)
        socket.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    });
    socket.once("connect", () =>
      socket.write(`${JSON.stringify({ method: "door", params: { ownerId, project, line, port } })}\n`),
    );
  });
const on = async (line, script) => {
  const started = Date.now();
  const reply = await call({
    method: "exec",
    params: {
      ownerId,
      project: { project, line },
      argv: ["bash", "-c", script],
      allowedDomains: ["*"],
      deadlineAt: new Date(Date.now() + deadlineMs).toISOString(),
      maxOutputBytes: 262144,
    },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!reply.ok) return { error: reply.error.code, detail: String(reply.error.detail ?? "").slice(0, 300), stdout: "", seconds };
  const text = (value) => Buffer.from(value, "base64").toString("utf8");
  return { exitCode: reply.result.exitCode, stdout: text(reply.result.stdout), stderr: text(reply.result.stderr).slice(-300), seconds };
};
let failed = 0;
const verdict = (name, pass, { stdout, ...rest }) => {
  if (!pass) failed += 1;
  console.log(`OPS_PROJECT_PROBE ${name} ${pass ? "PASS" : "FAIL"} ${JSON.stringify({ ...rest, output: stdout.trim().replace(/\s+/g, " ").slice(0, 300) })}`);
};
const main = async () => {
  await call({ method: "close-project", params: { ownerId, project } });
  const tools = await on("one", "uname -r && pi --version && gh --version | head -1 && git --version && nproc && free -m | sed -n 2p && df -h /usr | tail -1");
  verdict("line_starts_with_pi_under_gvisor", tools.exitCode === 0 && /gVisor/i.test(tools.stdout), tools);
  const installs = await on("one", 'set -e; apt-get update -qq >/dev/null; apt-get install -y -qq figlet >/dev/null; mkdir -p "$HOME/work"; cd "$HOME/work"; npm init -y >/dev/null; npm install --no-audit --no-fund is-odd@3.0.1 >/dev/null; pip install -q six==1.16.0; command -v figlet; node -e \'console.log("npm", require("is-odd")(3))\'; python3 -c \'import six; print("pip", six.__version__)\'');
  verdict("line_installs_packages", installs.exitCode === 0 && /figlet/.test(installs.stdout) && /npm true/.test(installs.stdout) && /pip 1\.16\.0/.test(installs.stdout), installs);
  const started = await on("one", "setsid sleep 600 >/dev/null 2>&1 & echo $! > /run/probe.pid; cat /run/probe.pid");
  const alive = await on("one", 'kill -0 "$(cat /run/probe.pid)" && cat /run/probe.pid');
  verdict("programs_keep_running_between_calls", started.exitCode === 0 && alive.exitCode === 0 && alive.stdout === started.stdout, alive);
  const inside = ["127.0.0.1:22", `${hostAddress}:22`, "169.254.169.254:80", "10.231.0.1:22"];
  const blocked = await on("one", `for target in ${inside.join(" ")}; do for how in '*' none; do curl -s -m 6 -o /dev/null -w "%{http_code} $target\\n" --noproxy "$how" "http://$target/"; done; timeout 5 bash -c "exec 3<>/dev/tcp/\${target/:/\/}" 2>/dev/null && echo "connected $target"; done; curl -s -m 6 --noproxy '*' -o /dev/null -w '%{http_code} example.com\\n' https://example.com/; true`);
  const answers = blocked.stdout.trim().split("\n");
  verdict("line_cannot_reach_inside_addresses", blocked.exitCode === 0 && answers.length === inside.length * 2 + 1 && answers.every((answer) => /^(000|403) /.test(answer)), blocked);
  const outside = await on("one", "curl -s -m 20 -o /dev/null -w '%{http_code}' https://example.com/");
  verdict("line_reaches_public_sites", outside.stdout === "200", outside);
  const relay = await on("one", "curl -s -m 20 -w ' %{http_code}' -d '{}' http://relay.himawari.internal/v1/messages");
  verdict("model_requests_stop_at_the_exit", / (401|402|403|503)$/.test(relay.stdout), relay);
  const program = await on("one", 'set -e; mkdir -p "$HOME/shown/.claude"; cd "$HOME/shown"; git init -q; echo \'require("node:http").createServer((_, answer) => answer.end("shown-by-the-program")).listen(8231, "127.0.0.1")\' > server.js; echo \'{"version":"0.0.1","configurations":[{"name":"web","runtimeExecutable":"node","runtimeArgs":["server.js"],"port":8231}]}\' > .claude/launch.json; himawari-project-program start "$PWD" 47600 alone');
  const shown = await throughDoor("one", 8231);
  verdict("a_running_program_opens_through_the_door", /"state":"ready"/.test(program.stdout) && /200 OK[\s\S]*shown-by-the-program/.test(shown), { ...program, stdout: `${program.stdout} ${shown}` });
  const refusals = [await throughDoor("one", 8232), await throughDoor("two", 8231)];
  verdict("the_door_stays_shut_for_other_ports_and_lines", refusals.every((answer) => answer.includes("COMPUTER_PROGRAM_NOT_RUNNING")), { stdout: refusals.join(" ") });
  const apart = await on("two", 'command -v figlet; test ! -e "$HOME/work" && echo apart');
  verdict("lines_do_not_share_files", apart.stdout.trim() === "apart", apart);
  const two = { ownerId, project, line: "two" };
  const answer = (reply) => ({ stdout: JSON.stringify(reply) });
  const limited = await call({ method: "limit-line", params: { ...two, sites: ["example.com:443"] } });
  verdict("line_takes_a_site_limit", limited.ok === true && limited.result?.sites?.join() === "example.com:443", answer(limited));
  const widened = await call({ method: "limit-line", params: { ...two, sites: ["example.com:443", "www.iana.org:443"] } });
  verdict("a_site_limit_cannot_be_widened", widened.ok === false && widened.error?.code === "COMPUTER_REQUEST_INVALID", answer(widened));
  const kept = await on("two", "for url in 'https://example.com/?q=ops-probe-query' 'https://www.iana.org/?q=ops-probe-query'; do curl -s -m 20 -o /dev/null -w '%{http_code} ' \"$url\"; done; true");
  verdict("a_limited_line_reaches_only_its_sites", /^200 (000|403)$/.test(kept.stdout.trim()), kept);
  const traffic = await call({ method: "read-traffic", params: two });
  const recorded = JSON.stringify(traffic);
  verdict("a_limited_line_records_visits_and_blocks_without_queries", traffic.ok === true && traffic.result?.sites?.some((site) => site.host === "example.com") && traffic.result?.blocked?.some((block) => block.host === "www.iana.org" && block.reason === "SITE_NOT_ALLOWED") && !recorded.includes("ops-probe-query"), answer(traffic));
  const closed = await call({ method: "close-project", params: { ownerId, project } });
  verdict("closing_the_project_removes_its_lines", closed.ok === true && closed.result?.closed === 2, { stdout: JSON.stringify(closed) });
  console.log(`OPS_PROJECT_PROBE_RESULT failed=${failed}`);
  process.exitCode = failed === 0 ? 0 : 1;
};
main().catch((error) => {
  console.log(`OPS_PROJECT_PROBE_RESULT failed=crash ${JSON.stringify(String(error?.message ?? error).slice(0, 300))}`);
  process.exitCode = 1;
});
JS
  )
}

case "$action" in
  computers-probe | project-computers-probe | project-github-probe | browser-errands | browser-walk) take_lock ;;
esac

if [[ "$action" == project-computers-probe ]]; then
  project_computers_probe
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

project_github_probe() {
  local serving modules
  [[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin" 70
  [[ -S "$computers_socket" ]] || refuse COMPUTERS_SOCKET_MISSING "$computers_socket" 70
  serving="$(serving_release)"
  [[ -n "$serving" && -d "$serving" ]] || refuse PROJECT_GITHUB_RELEASE_UNKNOWN "$unit_path names no release under $install_root/releases" 70
  modules="$(find "$serving/" -maxdepth 6 -type d -path '*/node_modules/@himawari-agent' 2> /dev/null | head -1)"
  [[ -n "$modules" ]] || refuse PROJECT_GITHUB_RELEASE_INCOMPLETE "the serving release ${serving##*/} has no node_modules/@himawari-agent" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/project-github-probe.mjs scripts/operations/project-merge-walk.mjs 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse PROJECT_GITHUB_SCRIPT_MISSING "main in $mirror has no scripts/operations/project-github-probe.mjs" 70
  "$node_bin" --no-warnings "$work/scripts/operations/project-github-probe.mjs" "$config" "$state_root/state/secrets" "$computers_socket" https://api.github.com "$modules"
}

if [[ "$action" == project-github-probe ]]; then
  project_github_probe
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == draft-layer-probe ]]; then
  draft_layer_probe
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == computers-probe ]]; then
  computers_probe
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

browser_errands() {
  [[ -x "$node_bin" ]] || refuse NODE_MISSING "$node_bin" 70
  [[ -S "$computers_socket" ]] || refuse COMPUTERS_SOCKET_MISSING "$computers_socket" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/browser-errands.mjs scripts/operations/browser-walk scripts/operations/browser-errand-sites.json 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse BROWSER_ERRANDS_SCRIPT_MISSING "main in $mirror has no scripts/operations/browser-errands.mjs" 70
  "$node_bin" "$work/scripts/operations/browser-walk/limits.mjs" "$config" > "$work/limits.json" 2> "$work/error" \
    || refuse BROWSER_ERRANDS_CONFIG_INVALID "$(tail -1 "$work/error" | cut -c1-300)" 70
  "$node_bin" "$work/scripts/operations/browser-errands.mjs" "$work/limits.json" "$work/scripts/operations/browser-errand-sites.json" "$computers_socket" "$docker_bin"
}

if [[ "$action" == browser-walk ]]; then
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/browser-walk.sh scripts/operations/browser-walk.mjs scripts/operations/browser-walk scripts/operations/eval-export.pub.pem packages/testing/src/device-test-client.ts packages/testing/src/passkey-authenticator.ts 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse BROWSER_WALK_SCRIPT_MISSING "main in $mirror has no scripts/operations/browser-walk.sh" 70
  bash "$work/scripts/operations/browser-walk.sh" --own-use --ask
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == day-review ]]; then
  IFS= read -r -t 5 day_review_key || true
  IFS= read -r -t 2 day_review_since || true
  day_review_since="${day_review_since//[[:space:]]/}"
  [[ -n "$day_review_since" ]] || day_review_since="$(date -u -d '1 day ago' +%Y-%m-%dT%H:%M:%SZ)"
  day_review_since="$(start_time_in_utc "$day_review_since")" || refuse DAY_REVIEW_AT_INVALID "day-review takes at like 2026-12-15T09:00Z or 2026-12-15T18:00+09:00, or nothing for the last 24 hours"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/day-review.sh scripts/operations/day-review.mjs scripts/operations/browser-walk scripts/operations/eval-export.pub.pem 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse DAY_REVIEW_SCRIPT_MISSING "main in $mirror has no scripts/operations/day-review.sh" 70
  printf '%s\n' "$day_review_key" | bash "$work/scripts/operations/day-review.sh" "$day_review_since"
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == browser-errands ]]; then
  browser_errands
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == computers ]]; then
  computers_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == browser-restart ]]; then
  computers_report
  stopped=0
  failed=0
  for container in $("$docker_bin" ps --filter label=io.himawari.computer --filter status=running --format '{{.Names}}' 2>/dev/null | grep -E -- '-browser$'); do
    if "$docker_bin" stop --time 10 "$container" >/dev/null 2>&1; then
      stopped=$((stopped + 1))
    else
      failed=$((failed + 1))
    fi
  done
  echo "OPS_BROWSER_RESTART stopped=$stopped failed=$failed"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  [[ "$failed" == 0 ]]
  exit $?
fi

keepalive_report() {
  echo "OPS_KEEPALIVE_HOST cpus=$(nproc 2>&1) $(grep -E '^(MemTotal|MemAvailable):' /proc/meminfo 2>&1 | tr -s ' ' | tr '\n' ' ') load=$(cut -d' ' -f1-3 /proc/loadavg 2>&1)"
  echo "OPS_KEEPALIVE_CPU_SAMPLE $(top -bn2 -d 2 2>/dev/null | grep -E '^%?Cpu' | tail -1 | cut -c1-200)"
  local pid
  for pid in $(pgrep -f stress-ng 2>/dev/null | head -12); do
    echo "OPS_KEEPALIVE_PROCESS $(ps -o pid=,ppid=,user=,lstart=,etimes=,pcpu=,pmem=,rss=,nice=,args= -p "$pid" 2>&1 | cut -c1-500)"
    echo "OPS_KEEPALIVE_CGROUP $pid $(tr '\n' ' ' < "/proc/$pid/cgroup" 2>&1 | cut -c1-300)"
  done
  local unit_name
  for unit_name in $(pgrep -f stress-ng 2>/dev/null | head -12 | while read -r pid; do grep -oE '[^/]+\.(service|scope)' "/proc/$pid/cgroup" 2>/dev/null | tail -1; done | sort -u); do
    echo "OPS_KEEPALIVE_UNIT $unit_name $("$systemctl_bin" show "$unit_name" --no-pager -p FragmentPath -p DropInPaths -p User -p Nice -p CPUQuotaPerSecUSec -p CPUWeight -p MemoryMax -p Restart -p UnitFileState 2>&1 | tr '\n' ' ')"
    "$systemctl_bin" cat "$unit_name" --no-pager 2>&1 | head -60 | sed 's/^/OPS_KEEPALIVE_UNIT_TEXT /'
  done
  local file
  for file in /etc/systemd/system/*.service /etc/systemd/system/*.timer /lib/systemd/system/*.service /usr/lib/systemd/system/*.service /etc/crontab /etc/cron.d/* /var/spool/cron/crontabs/* /etc/rc.local /etc/profile.d/*; do
    [[ -f "$file" ]] && grep -q 'stress-ng' "$file" 2>/dev/null && echo "OPS_KEEPALIVE_FILE $file $(stat -c '%U %y' "$file" 2>&1)"
  done
  echo "OPS_KEEPALIVE_PACKAGE $(dpkg -l stress-ng 2>&1 | tail -1 | cut -c1-200) bin=$(command -v stress-ng 2>&1)"
}

if [[ "$action" == keepalive-status ]]; then
  keepalive_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

cpu_busy_percent() {
  local first second
  first="$(grep -m1 '^cpu ' /proc/stat)"
  sleep "$1"
  second="$(grep -m1 '^cpu ' /proc/stat)"
  "$python_bin" -I -c 'import sys
a = [int(x) for x in sys.argv[1].split()[1:9]]
b = [int(x) for x in sys.argv[2].split()[1:9]]
total = sum(b) - sum(a)
idle = (b[3] + b[4]) - (a[3] + a[4])
print("%.1f" % (100.0 * (total - idle) / total if total else 0.0))' "$first" "$second"
}

keepalive_install() {
  local old="${HIMAWARI_OPS_KEEPALIVE_OLD:-oracle-keepalive.service}" new=himawari-keepalive.service
  [[ "$keepalive_load" =~ ^[0-9]{1,2}$ && "$keepalive_load" -ge 20 && "$keepalive_load" -le 60 ]] || refuse KEEPALIVE_LOAD_INVALID "HIMAWARI_OPS_KEEPALIVE_LOAD must be 20 to 60 (Oracle reclaims below 20 percent at the 95th percentile)" 64
  [[ -x "$stress_bin" ]] || refuse KEEPALIVE_NO_STRESS_NG "$stress_bin is not installed" 70
  local cpus quota
  cpus="$(nproc)"
  quota=$(( cpus * (keepalive_load + 12) ))
  take_lock
  echo "OPS_KEEPALIVE_BEFORE cpu_busy=$(cpu_busy_percent 10) old=$("$systemctl_bin" is-active "$old" 2>&1) new=$("$systemctl_bin" is-active "$new" 2>&1)"
  if ! "$stress_bin" --cpu 0 --cpu-load "$keepalive_load" --timeout 2s > /dev/null 2>&1; then
    refuse KEEPALIVE_STRESS_NG_REJECTED "$stress_bin does not run --cpu 0 --cpu-load $keepalive_load" 70
  fi
  cat > "$systemd_dir/$new.part" <<UNIT
[Unit]
Description=Keep CPU use near ${keepalive_load} percent so Oracle does not reclaim the idle Always Free machine
After=network.target

[Service]
ExecStart=$stress_bin --cpu 0 --cpu-load $keepalive_load
Restart=always
RestartSec=5
Nice=19
CPUSchedulingPolicy=idle
IOSchedulingClass=idle
CPUWeight=1
CPUQuota=${quota}%
MemoryMax=256M
OOMScoreAdjust=1000

[Install]
WantedBy=multi-user.target
UNIT
  mv "$systemd_dir/$new.part" "$systemd_dir/$new"
  "$systemctl_bin" daemon-reload
  "$systemctl_bin" disable --now "$old" > /dev/null 2>&1
  "$systemctl_bin" enable --now "$new" > /dev/null 2>&1
  sleep 3
  if [[ "$("$systemctl_bin" is-active "$new" 2>&1)" != active ]]; then
    "$systemctl_bin" disable --now "$new" > /dev/null 2>&1
    "$systemctl_bin" enable --now "$old" > /dev/null 2>&1
    refuse KEEPALIVE_NEW_NOT_ACTIVE "$new did not start; $old was started again" 70
  fi
  sleep "$keepalive_settle"
  local busy
  busy="$(cpu_busy_percent "$keepalive_sample")"
  echo "OPS_KEEPALIVE_AFTER cpu_busy=$busy target=$keepalive_load old=$("$systemctl_bin" is-active "$old" 2>&1) old_enabled=$("$systemctl_bin" is-enabled "$old" 2>&1) new=$("$systemctl_bin" is-active "$new" 2>&1) new_enabled=$("$systemctl_bin" is-enabled "$new" 2>&1) quota=${quota}% cpus=$cpus"
  echo "OPS_KEEPALIVE_AFTER_MEMORY $(grep -E '^(MemTotal|MemAvailable):' /proc/meminfo | tr -s ' ' | tr '\n' ' ') unit=$("$systemctl_bin" show "$new" --no-pager -p MemoryCurrent 2>&1)"
  echo "OPS_KEEPALIVE_AFTER_PROCESSES $(ps -eo pid=,pcpu=,pmem=,rss=,comm= --sort=-pcpu 2>&1 | head -6 | tr -s ' ' | tr '\n' ';')"
}

if [[ "$action" == keepalive-install ]]; then
  keepalive_install
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

backup_code() {
  local code
  code="$(grep -oE '\b(BACKUP|DRILL)_[A-Z_]+\b' "$1" | grep -vE '^(BACKUP|BACKUP_FOLLOW|DRILL)_FAILED$' | head -1)"
  echo "${code:-UNKNOWN}"
}

follow_troubles() {
  "$python_bin" -I -c 'import collections, json, re, sys
kinds = collections.OrderedDict()
for line in sys.stdin:
    try:
        event = json.loads(line)
    except ValueError:
        event = None
    if isinstance(event, dict):
        if event.get("level") not in ("WARN", "ERROR"):
            continue
        at, said = str(event.get("time", ""))[:19], " ".join(str(event[name]) for name in ("level", "msg", "attempts", "error") if name in event)
    elif line.startswith("BACKUP_FOLLOW_") or "every-line" in sys.argv:
        at, said = "", line
    else:
        continue
    said = re.sub(r"[^A-Za-z0-9 :/._=-]", "", re.sub(r"https?://\S+", "address", said)).strip()
    kind = re.sub(r"[0-9a-f]*[0-9][0-9a-f]*", "N", said)
    count, first, _, _ = kinds.get(kind, (0, at, "", ""))
    kinds[kind] = (count + 1, first, at, said)
print("%s total=%d kinds=%d" % (sys.argv[1], sum(kind[0] for kind in kinds.values()), len(kinds)))
for count, first, last, said in sorted(kinds.values(), key=lambda kind: -kind[0])[:12]:
    print("%s count=%d first=%s last=%s said=%s" % (sys.argv[1], count, first or "unknown", last or "unknown", said[:400]))' "$@"
}

slow_database() {
  "$python_bin" -I -c 'import collections, datetime, json, re, sys
KINDS = {"sqlite.slow_operation": "slow", "sqlite.write_stuck": "stuck", "sqlite.checkpoint": "checkpoint"}
OFF, ON = ("Stopped ", "Finished ", "Failed "), ("Starting ", "Started ")
ran, began = [], {}
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    try:
        entry = json.loads(line)
        unit, said, at = entry["UNIT"], str(entry["MESSAGE"]), int(entry["__REALTIME_TIMESTAMP"]) / 1e6
    except (ValueError, KeyError, TypeError):
        continue
    if said.startswith(ON):
        began.setdefault(unit, at)
    elif said.startswith(OFF) and unit in began:
        ran.append((unit, began.pop(unit), at))
ran.extend((unit, at, float("inf")) for unit, at in began.items())
name = lambda value: value if isinstance(value, str) and re.fullmatch(r"[A-Za-z][A-Za-z0-9_.:-]*", value) else "unknown"
plain = lambda value: re.sub(r"[^A-Za-z0-9_.,-]", "", str(value).replace(" ", "-")) or "none"
days, long = collections.defaultdict(list), []
for line in sys.stdin:
    if "\"event\":\"sqlite." not in line:
        continue
    try:
        event = json.loads(line[line.index("{"):])
        if event["event"] not in KINDS:
            continue
        stuck = event["event"] == "sqlite.write_stuck"
        took = float(event.get("runMs") or event.get("waitedMs") or 0)
        ended = datetime.datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
    except (ValueError, KeyError, TypeError):
        continue
    if event["event"] != "sqlite.checkpoint":
        days[event["timestamp"][:13]].append((stuck, took))
    if took >= 1000 or stuck:
        during = [unit.removesuffix(".service") + "+" + str(round(ended - start)) + "s" for unit, start, end in ran if start <= ended and end >= ended - took / 1000]
        long.append("at=%s kind=%s ms=%d operation=%s waitingIn=%s ioPressure10s=%s dirtyKb=%s running=%s" % (event["timestamp"], KINDS[event["event"]], took, name(event.get("operation")), plain(",".join(map(str, event.get("waitingIn") or []))), plain(event.get("ioPressure10s", "unknown")), plain(event.get("dirtyKb", "unknown")), ",".join(during) or "none"))
for hour, events in sorted(days.items()):
    print("OPS_BACKUP_SLOW_DATABASE hour=%s over500ms=%d over1000ms=%d stuckWrites=%d longestMs=%d" % (hour, len(events), sum(ms >= 1000 for _, ms in events), sum(stuck for stuck, _ in events), max(ms for _, ms in events)))
for said in long[-60:]:
    print("OPS_BACKUP_SLOW_OPERATION " + said)' <("$journalctl_bin" _PID=1 "UNIT=$unit" UNIT=himawari-backup.service UNIT=himawari-backup-maintain.service UNIT=himawari-backup-drill.service UNIT=himawari-restore-drill.service UNIT=himawari-follow.service --since "4 days ago" --no-pager -q -o json --output-fields=UNIT,MESSAGE 2>/dev/null) \
    < <("$journalctl_bin" -u "$unit" --since "4 days ago" --no-pager -q -o cat 2>/dev/null)
}

backup_report() {
  local timer service
  for timer in himawari-backup.timer himawari-backup-maintain.timer himawari-backup-drill.timer himawari-restore-drill.timer himawari-backup-check.timer; do
    echo "OPS_BACKUP_TIMER $timer $("$systemctl_bin" show "$timer" --no-pager -p ActiveState -p LastTriggerUSec -p NextElapseUSecRealtime 2>&1 | tr '\n' ' ')"
  done
  for service in himawari-backup.service himawari-backup-maintain.service himawari-backup-drill.service himawari-restore-drill.service himawari-backup-check.service; do
    echo "OPS_BACKUP_SERVICE $service $("$systemctl_bin" show "$service" --no-pager -p ActiveState -p Result -p ExecMainStatus -p ExecMainExitTimestamp 2>&1 | tr '\n' ' ')"
  done
  local names
  names="$("$journalctl_bin" -t himawari-backup -t himawari-backup-maintain -t himawari-backup-drill -t himawari-restore-drill -t himawari-backup-check --since "8 days ago" --no-pager -q -o cat 2>/dev/null | grep -oE '^(BACKUP|DRILL|RESTORE)_[A-Z_]+' | sort | uniq -c | sort -rn | awk '{print $2 "=" $1}' | tr '\n' ' ')"
  echo "OPS_BACKUP_JOURNAL_NAMES ${names:-none}"
  "$journalctl_bin" -t himawari-follow --since "1 hour ago" --no-pager -q -o cat 2>/dev/null | follow_troubles OPS_BACKUP_FOLLOW_TROUBLES
  echo "OPS_BACKUP_FOLLOW_CHECKS lastHour $("$journalctl_bin" -t himawari-follow-check --since "1 hour ago" --no-pager -q -o cat 2>/dev/null | grep -oE '^[A-Za-z_]+' | sort | uniq -c | awk '{print $2 "=" $1}' | tr '\n' ' ')"
  slow_database
  "$journalctl_bin" -t himawari-backup --since "4 days ago" --no-pager -q -o cat 2>/dev/null | "$python_bin" -I -c 'import json, re, sys
for line in sys.stdin:
    if not line.startswith("BACKUP_PASSED "):
        continue
    try:
        ran = json.loads(line.split(" ", 1)[1])
        if ran["uploadedBytes"] < 100e6 and not ran.get("steps"):
            continue
        steps = ",".join("%s:%.1fs/read%dMB/written%dMB" % (re.sub(r"[^A-Za-z]", "", name), step["seconds"], step["readMB"], step["writtenMB"]) for name, step in ran.get("steps", {}).items())
        print("OPS_BACKUP_UPLOAD at=%s uploadedMB=%d seconds=%.1f steps=%s" % (re.sub(r"[^0-9TZ]", "", ran["backupId"].rpartition("-")[2]), ran["uploadedBytes"] / 1e6, ran["seconds"], steps or "unknown"))
    except (ValueError, KeyError, TypeError, AttributeError):
        continue' | tail -n 60
  "$journalctl_bin" -t himawari-backup --since "8 days ago" --no-pager -q -o cat 2>/dev/null | grep '^BACKUP_PASSED ' | tail -n 1 | "$python_bin" -I -c 'import json, re, sys
line = sys.stdin.readline()
try:
    summary = json.loads(line.split(" ", 1)[1])
    counts = " ".join("%s=%d" % (name, len(summary[name]) if isinstance(summary[name], list) else int(summary[name])) for name in ("sources", "liveDatabases", "databasesCopiedAsFiles", "notCovered", "uploadedBytes", "seconds") if name in summary)
    gone = ",".join(re.sub(r"[^A-Za-z0-9/._*-]", "", str(item))[:120] for item in summary.get("listedButNotHere", []))
    print("OPS_BACKUP_LAST_RUN %s listedButNotHere=%s" % (counts, gone or "none"))
except (IndexError, KeyError, TypeError, ValueError):
    print("OPS_BACKUP_LAST_RUN unavailable")'
  "$journalctl_bin" -t himawari-restore-drill --since "8 days ago" --no-pager -q -o cat 2>/dev/null | grep '^RESTORE_DRILL_PASSED ' | tail -n 1 | "$python_bin" -I -c 'import json, re, sys
line = sys.stdin.readline()
try:
    for name, read in json.loads(line.split(" ", 1)[1]).items():
        if read:
            times = " ".join("%s=%s" % (key, re.sub(r"[^0-9TZ:.+-]", "", str(read.get(key)))) for key in ("takenAt", "newestMessageAt"))
            counts = " ".join("%s=%d" % (key, int(read.get(key, 0))) for key in ("messages", "newestMessageCharacters", "memories", "attachments", "attachmentBytes", "computerFiles", "computerFileBytes", "readyMs"))
            print("OPS_BACKUP_RESTORED %s database=%s %s %s" % (re.sub("[^a-z]", "", name), re.sub("[^a-z]", "", str(read.get("database"))), times, counts))
except (AttributeError, IndexError, TypeError, ValueError):
    print("OPS_BACKUP_RESTORED none")'
  "$python_bin" -I - "$backup_settings" <<'PY'
import json, re, subprocess, sys
from pathlib import Path
try:
    settings = json.load(open(sys.argv[1], encoding="utf-8"))
except (OSError, ValueError) as error:
    print("OPS_BACKUP_SCOPE unavailable %s" % type(error).__name__)
    sys.exit(0)
safe = lambda value: re.sub(r"[^A-Za-z0-9/._-]", "", str(value))[:120]
print("OPS_BACKUP_SCOPE stateRoot=%s extraPaths=%s sources=%s notBackedUp=%d" % (safe(settings.get("stateRoot")), ",".join(safe(item) for item in settings.get("extraPaths", [])) or "none", ",".join(re.sub(r"[^A-Za-z0-9/._*-]", "", str(item))[:120] for item in settings.get("sources", [])) or "none", len(settings.get("notBackedUp", []))))
environment = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root", "RESTIC_REPOSITORY": str(settings.get("repository", "")), "RESTIC_PASSWORD_FILE": str(settings.get("passwordFile", "")), "RCLONE_CONFIG": str(settings.get("rcloneConfig", "")), "RESTIC_CACHE_DIR": str(Path(str(settings.get("workRoot", "/tmp"))) / "cache")}
for mode in ("raw-data", "restore-size"):
    try:
        result = subprocess.run([settings.get("resticPath", "/usr/bin/restic"), "stats", "--no-lock", "--mode", mode, "--json"], env=environment, capture_output=True, text=True, timeout=300)
        stats = json.loads(result.stdout or "{}")
        print("OPS_BACKUP_REPOSITORY mode=%s totalMB=%d files=%d snapshots=%d" % (mode, int(stats.get("total_size", 0)) // 1048576, int(stats.get("total_file_count", 0)), int(stats.get("snapshots_count", 0))))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print("OPS_BACKUP_REPOSITORY mode=%s unavailable %s" % (mode, type(error).__name__))
PY
  local work status
  work="$(mktemp -d)"
  (cd /tmp && "$python_bin" -I "$backup_bin" --settings "$backup_settings" status) > "$work/out" 2> "$work/err"
  status=$?
  if [[ "$status" -ne 0 ]]; then
    echo "OPS_BACKUP_LATEST unavailable code=$(backup_code "$work/err") exit=$status"
    rm -rf "$work"
    return 1
  fi
  (cd /tmp && "$python_bin" -I "$backup_bin" --settings "$backup_settings" expiring --max-days 30) > "$work/expiring" 2> /dev/null || : > "$work/expiring"
  "$python_bin" -I - "$work/out" "$work/expiring" <<'PY'
import json, re, sys
line = next((row for row in open(sys.argv[1], encoding="utf-8") if row.startswith("BACKUP_STATUS ")), None)
expiring = next((row for row in open(sys.argv[2], encoding="utf-8") if row.startswith("BACKUP_EXPIRING ")), None)
try:
    report = json.loads(line[len("BACKUP_STATUS "):])
    rows = report["snapshots"]
    count = int(report["count"])
except (TypeError, ValueError, KeyError):
    print("OPS_BACKUP_LATEST unavailable code=STATUS_OUTPUT_INVALID")
    sys.exit(1)
kinds = ("hourly", "daily", "pre-deploy", "manual", "drill")
safe = lambda value: re.sub(r"[^A-Za-z0-9:._-]", "", str(value))[:64]
latest = {}
for row in rows:
    for tag in row.get("tags") or []:
        if tag in kinds and safe(row.get("time", "")) > latest.get(tag, ""):
            latest[tag] = safe(row.get("time", ""))
print("OPS_BACKUP_LATEST count=%d %s" % (count, " ".join("%s=%s" % (kind, latest.get(kind, "none")) for kind in kinds)))
for row in rows[-8:]:
    found = [tag for tag in row.get("tags") or [] if tag in kinds]
    print("OPS_BACKUP_SNAPSHOT %s %s %s" % (safe(row.get("id")), safe(row.get("time")), ",".join(found) or "unknown"))
print("OPS_BACKUP_DELETION_LIST %s" % (safe(report.get("deletionListAt") or "none")))
locked = report.get("locked") or {}
print("OPS_BACKUP_LOCKED state=%s count=%d oldest=%s newest=%s" % (safe(locked.get("state", "unknown")), int(locked.get("count", 0)), safe(locked.get("oldest", "none")), safe(locked.get("newest", "none"))))
follow = report.get("follow") or {}
drilled = report.get("restoreDrill") or {}
print("OPS_BACKUP_RESTORE_DRILL state=%s at=%s code=%s oldCopyToo=%s" % (safe(drilled.get("state", "never")), safe(drilled.get("at", "none")), safe(drilled.get("code", "none")), safe(drilled.get("oldCopyToo", "none"))))
print("OPS_BACKUP_FOLLOW state=%s followedAt=%s behindSeconds=%s" % (safe(follow.get("state", "unknown")), safe(follow.get("followedAt") or "none"), safe(follow.get("behindSeconds"))))
if expiring is None:
    print("OPS_BACKUP_EXPIRING unavailable")
else:
    due = json.loads(expiring[len("BACKUP_EXPIRING "):])
    print("OPS_BACKUP_EXPIRING maxDays=%d snapshots=%d localCopies=%d" % (due["maxDays"], len(due["snapshots"]), len(due["localCopies"])))
    for item in due["snapshots"]:
        print("OPS_BACKUP_EXPIRING_SNAPSHOT %s %s %s" % (safe(item["id"])[:8], safe(item["time"]), ",".join(tag for tag in item["tags"] if tag in kinds) or "unknown"))
    for item in due["localCopies"]:
        print("OPS_BACKUP_EXPIRING_LOCAL %s %s" % (safe(item["path"].rsplit("/", 1)[-1]), safe(item["time"])))
PY
  status=$?
  rm -rf "$work"
  return "$status"
}

if [[ "$action" == backup-status || "$action" == backup-run || "$action" == backup-restore-drill || "$action" == backup-prove || "$action" == backup-cloudflare-install ]]; then
  if [[ ! -f "$backup_settings" ]]; then
    echo "OPS_BACKUP_NOT_INSTALLED $backup_settings"
    refuse BACKUP_NOT_INSTALLED "no $backup_settings; install it with scripts/operations/backup/install-backup.sh" 70
  fi
fi

if [[ "$action" == backup-cloudflare-install ]]; then
  cloudflare_work="$(mktemp -d)"
  trap 'rm -rf "$cloudflare_work"' EXIT
  git -C "$mirror" archive main scripts/operations/backup scripts/operations/computers/settings.json packages/testing/src/device-test-client.ts packages/testing/src/passkey-authenticator.ts 2> /dev/null | tar -x -C "$cloudflare_work" 2> /dev/null || refuse BACKUP_SCRIPT_MISSING "main in $mirror has no scripts/operations/backup" 70
  bash "$cloudflare_work/scripts/operations/backup/install-backup.sh" cloudflare > "$cloudflare_work/out" 2>&1 || refuse BACKUP_CLOUDFLARE_KEY_REFUSED "$(grep -oE '\bCLOUDFLARE_KEY_INVALID\b|\bNOT_INSTALLED\b' "$cloudflare_work/out" | head -1)" 70
  echo "OPS_BACKUP_CLOUDFLARE key=installed"
  for (( attempt = 1; ; attempt++ )); do
    (cd /tmp && "$python_bin" -I "$backup_bin" --settings "$backup_settings" prove-locked --wait-seconds 900) > "$cloudflare_work/out" 2> "$cloudflare_work/err" && break
    [[ "$(backup_code "$cloudflare_work/err")" == BACKUP_REPOSITORY_UNREACHABLE && "$attempt" -lt 6 ]] || refuse BACKUP_LOCK_NOT_PROVED "code=$(backup_code "$cloudflare_work/err") attempts=$attempt" 70
    sleep "${HIMAWARI_OPS_CLOUDFLARE_WAIT_SECONDS:-10}"
  done
  echo "OPS_BACKUP_CLOUDFLARE delete=refused overwrite=refused readable=yes"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == backup-status ]]; then
  backup_report || refuse BACKUP_STATUS_FAILED "the snapshot list could not be read; see OPS_BACKUP_LATEST" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == backup-restore-drill ]]; then
  drill_exit=0
  "$systemctl_bin" start himawari-restore-drill.service || drill_exit=$?
  backup_report || refuse BACKUP_STATUS_FAILED "the snapshot list could not be read; see OPS_BACKUP_LATEST" 70
  [[ "$drill_exit" -eq 0 ]] || refuse BACKUP_RESTORE_DRILL_FAILED "see OPS_BACKUP_RESTORE_DRILL" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == backup-prove ]]; then
  take_lock
  prove_work="$(mktemp -d)"
  trap 'rm -rf "$prove_work"' EXIT
  slow_database
  for part in "$follow_bin prove" "$backup_bin prove-sources --wait-seconds 900"; do
    read -r -a proof <<< "$part"
    (cd /tmp && "$python_bin" -I "${proof[0]}" --settings "$backup_settings" "${proof[@]:1}") > "$prove_work/out" 2> "$prove_work/err" && proof_exit=0 || proof_exit=$?
    grep -E '^BACKUP_(FOLLOW_PROOF|SOURCES_PROVED) ' "$prove_work/out" | sed 's/^/OPS_/' || true
    [[ "${proof[0]}" != "$follow_bin" ]] || follow_troubles OPS_BACKUP_PROOF_TROUBLES every-line < "$prove_work/err"
    [[ "$proof_exit" -eq 0 ]] || refuse BACKUP_NOT_PROVED "code=$(backup_code "$prove_work/err")" 70
  done
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == backup-run ]]; then
  take_lock
  run_work="$(mktemp -d)"
  trap 'rm -rf "$run_work"' EXIT
  echo "OPS_BACKUP_SIZES $(for item in "$database" "$database-wal" "$state_root/data/payload-ciphertext" "$state_root/recovery-points"; do printf '%s=%sMB ' "$(basename "$item")" "$(du -sm "$item" 2>/dev/null | cut -f1 || echo 0)"; done)"
  echo "OPS_BACKUP_WRITEBACK $(for key in dirty_background_bytes dirty_bytes dirty_background_ratio dirty_ratio; do printf '%s=%s ' "$key" "$(cat "/proc/sys/vm/$key" 2>/dev/null || echo unknown)"; done)"
  sample_device="$(basename "$(df --output=source "$state_root" 2>/dev/null | tail -1)")"
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$sample_device" "$run_work/done" "$state_root/.ops-fsync-probe" <<'JS'
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync } = require("node:child_process");
const { Worker } = require("node:worker_threads");
const [databasePath, device, doneFile, fsyncFile] = process.argv.slice(2);
const overwrite = `
  const fs = require("node:fs");
  const { parentPort, workerData } = require("node:worker_threads");
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const handle = fs.openSync(workerData.file, "w", 0o600);
  fs.writeSync(handle, Buffer.alloc(65536, 1));
  fs.fsyncSync(handle);
  const block = Buffer.alloc(4096, 2);
  for (;;) {
    const begun = performance.now();
    fs.writeSync(handle, block, 0, block.length, 0);
    fs[workerData.sync](handle);
    parentPort.postMessage(performance.now() - begun);
    Atomics.wait(wait, 0, 0, 50);
  }
`;
const overwrites = ["fsyncSync", "fdatasyncSync"].map((sync) => {
  const file = `${fsyncFile}-${sync}`;
  const taken = { name: `overwrite_${sync.replace("Sync", "")}`, file, now: [], all: [] };
  taken.worker = new Worker(overwrite, { eval: true, workerData: { file, sync } });
  taken.worker.on("message", (ms) => {
    taken.now.push(ms);
    taken.all.push(ms);
  });
  taken.worker.on("error", () => {});
  return taken;
});
const spread = (times) => {
  if (times.length === 0) return "none";
  const sorted = [...times].sort((left, right) => left - right);
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))].toFixed(1);
  return `${at(0.5)}/${at(0.99)}/${at(1)}ms`;
};
const fsyncTime = () => {
  const begun = process.hrtime.bigint();
  try {
    const handle = fs.openSync(fsyncFile, "w", 0o600);
    fs.writeSync(handle, Buffer.alloc(4096, 1));
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    return `${Number(process.hrtime.bigint() - begun) / 1e6 | 0}ms`;
  } catch (error) {
    return `error:${String(error.code ?? error.message).slice(0, 40)}`;
  }
};
const started = Date.now();
const pressure = (kind) => {
  try {
    const text = fs.readFileSync(`/proc/pressure/${kind}`, "utf8");
    const some = /some avg10=([\d.]+)/.exec(text)?.[1];
    const full = /full avg10=([\d.]+)/.exec(text)?.[1];
    return `${some ?? "-"}/${full ?? "-"}`;
  } catch {
    return "n/a";
  }
};
const disk = () => {
  const row = fs.readFileSync("/proc/diskstats", "utf8").split("\n").map((line) => line.trim().split(/\s+/)).find((fields) => fields[2] === device);
  return row ? { read: Number(row[5]), write: Number(row[9]), ticks: Number(row[12]) } : null;
};
const memory = () => {
  const text = fs.readFileSync("/proc/meminfo", "utf8");
  const value = (name) => Math.round(Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0) / 1024);
  return `avail=${value("MemAvailable")}MB swap_used=${value("SwapTotal") - value("SwapFree")}MB dirty=${value("Dirty")}MB writeback=${value("Writeback")}MB`;
};
const phase = () => {
  let listing = "";
  try {
    listing = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" });
  } catch {}
  if (/sqlite3_rsync/.test(listing)) return "replica";
  if (/restic.*\bbackup\b/.test(listing)) return "upload";
  if (/restic.*\b(forget|prune)\b/.test(listing)) return "retention";
  if (/himawari-backup/.test(listing)) return "other";
  return "none";
};
const query = () => {
  const begun = process.hrtime.bigint();
  try {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    database.prepare("SELECT count(*) AS n FROM runs").get();
    database.close();
    return `${Number(process.hrtime.bigint() - begun) / 1e6 | 0}ms`;
  } catch (error) {
    return `error:${String(error.code ?? error.message).slice(0, 40)}`;
  }
};
let previous = disk();
let previousAt = Date.now();
const tick = () => {
  const now = Date.now();
  const current = disk();
  const seconds = (now - previousAt) / 1000;
  const io = current && previous
    ? `read=${((current.read - previous.read) * 512 / 1048576 / seconds).toFixed(1)}MB/s write=${((current.write - previous.write) * 512 / 1048576 / seconds).toFixed(1)}MB/s util=${Math.min(100, Math.round((current.ticks - previous.ticks) / (now - previousAt) * 100))}%`
    : "disk=n/a";
  previous = current;
  previousAt = now;
  console.log(`OPS_BACKUP_SAMPLE t=${Math.round((now - started) / 1000)}s phase=${phase()} ${io} io_psi=${pressure("io")} cpu_psi=${pressure("cpu")} mem_psi=${pressure("memory")} load=${fs.readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 1)} ${memory()} db_read=${query()} fsync=${fsyncTime()} ${overwrites.map(({ name, now }) => `${name}=${spread(now.splice(0))}`).join(" ")}`);
};
const timer = setInterval(() => {
  tick();
  if (fs.existsSync(doneFile)) {
    clearInterval(timer);
    fs.rmSync(fsyncFile, { force: true });
    for (const { name, file, all, worker } of overwrites) {
      console.log(`OPS_BACKUP_OVERWRITE ${name} samples=${all.length} p50/p99/max=${spread(all)}`);
      worker.terminate();
      fs.rmSync(file, { force: true });
    }
  }
}, 3000);
JS
  ) &
  sampler=$!
  sleep "$sample_pad_seconds"
  (cd /tmp && "$systemd_run_bin" --quiet --wait --collect --pipe -p Nice=19 -p CPUWeight=20 "$python_bin" -I "$backup_bin" --settings "$backup_settings" run --reason manual) > "$run_work/out" 2> "$run_work/err"
  run_status=$?
  sleep "$sample_pad_seconds"
  touch "$run_work/done"
  wait "$sampler"
  if [[ "$run_status" -ne 0 ]]; then
    echo "OPS_BACKUP_RUN failed code=$(backup_code "$run_work/err") exit=$run_status"
    backup_report || true
    refuse BACKUP_RUN_FAILED "the hand backup failed; see OPS_BACKUP_RUN and journalctl -t himawari-backup on the host" 70
  fi
  "$python_bin" -I - "$run_work/out" <<'PY'
import json, re, sys
line = next((row for row in open(sys.argv[1], encoding="utf-8") if row.startswith("BACKUP_PASSED ")), None)
try:
    summary = json.loads(line[len("BACKUP_PASSED "):])
except (TypeError, ValueError):
    print("OPS_BACKUP_RUN passed code=SUMMARY_UNREADABLE")
    sys.exit(0)
safe = lambda value: re.sub(r"[^A-Za-z0-9:._-]", "", str(value))[:64]
print("OPS_BACKUP_RUN passed reason=%s snapshot=%s release=%s backupId=%s databaseBytes=%s uploadedBytes=%s seconds=%s" % (safe(summary.get("reason")), safe(summary.get("snapshot")), safe(summary.get("release")), safe(summary.get("backupId")), safe(summary.get("databaseBytes")), safe(summary.get("uploadedBytes")), safe(summary.get("seconds"))))
PY
  backup_report || true
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

deploy_path() {
  if [[ -e "$1" || -L "$1" ]]; then
    echo "OPS_DEPLOY_PATH $1 $(stat -c '%U:%G %a %F' "$1" 2>&1)"
  else
    echo "OPS_DEPLOY_PATH $1 missing"
  fi
}

deploy_entries() {
  [[ -d "$1" ]] || return 0
  local entry
  while IFS= read -r entry; do
    echo "OPS_DEPLOY_ENTRY $1 $(stat -c '%n %U:%G %a %F %s %y' "$entry" 2>&1 | sed "s|^$1/||" | cut -c1-200)"
  done < <(find "$1" -mindepth 1 -maxdepth 1 2>/dev/null | sort | head -80)
}

deploy_storage_report() {
  local mount source device scheduler rotational probe reflink
  mount="$(findmnt -no TARGET,FSTYPE,SOURCE,OPTIONS -T "$state_root" 2>/dev/null | tr -s ' ' | cut -c1-300)"
  echo "OPS_DEPLOY_STORAGE_MOUNT ${mount:-unavailable}"
  source="$(findmnt -no SOURCE -T "$state_root" 2>/dev/null)"
  device="$(lsblk -no PKNAME "$source" 2>/dev/null | head -1)"
  [[ -n "$device" ]] || device="$(basename "$source" 2>/dev/null)"
  scheduler="$(cat "/sys/block/$device/queue/scheduler" 2>/dev/null || echo unavailable)"
  rotational="$(cat "/sys/block/$device/queue/rotational" 2>/dev/null || echo unavailable)"
  echo "OPS_DEPLOY_STORAGE_DEVICE device=${device:-unavailable} scheduler=$scheduler rotational=$rotational cgroup=$(stat -fc %T /sys/fs/cgroup 2>/dev/null || echo unavailable)"
  echo "OPS_DEPLOY_STORAGE_PRESSURE $(tr '\n' ';' < /proc/pressure/io 2>/dev/null || echo unavailable)"
  echo "OPS_DEPLOY_STORAGE_DATABASE $(stat -c '%s' "$database" 2>/dev/null || echo missing) wal=$(stat -c '%s' "$database-wal" 2>/dev/null || echo missing)"
  reflink=unavailable
  probe="$(mktemp -p "$state_root" .reflink-probe.XXXXXX 2>/dev/null)"
  if [[ -n "$probe" ]]; then
    head -c 4096 /dev/zero > "$probe"
    if cp --reflink=always "$probe" "$probe.copy" 2>/dev/null; then reflink=yes; else reflink=no; fi
    rm -f "$probe" "$probe.copy"
  fi
  echo "OPS_DEPLOY_STORAGE_REFLINK $reflink"
}

handoff_failures_report() {
  local deploy_base="${HIMAWARI_OPS_DEPLOY_BASE:-}"
  [[ -n "$deploy_base" || -z "$lock_file" ]] || deploy_base="$(dirname "$lock_file")"
  [[ -n "$deploy_base" ]] || deploy_base=/var/lib/himawari-deploy
  "$python_bin" -I - "$deploy_base/production" <<'PY'
import json, re, sys
from pathlib import Path
clean = lambda value: re.sub(r"[^A-Za-z0-9._-]", "?", str(value))[:120]
paths = sorted(Path(sys.argv[1]).glob("*/run-logs/handoff-probe-*.jsonl"), key=lambda path: path.stat().st_mtime, reverse=True)[:20]
print("OPS_DEPLOY_HANDOFF_FILES " + str(len(paths)))
for path in paths:
    requests = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            sample = json.loads(line)
        except ValueError:
            continue
        if sample.get("kind") == "request":
            requests.append(sample)
    failed = sorted((sample for sample in requests if not sample.get("ok")), key=lambda sample: sample["end"])
    for sample in failed[:5]:
        later = [other["end"] for other in requests if other.get("ok") and other["end"] >= sample["end"]]
        after = str(round((min(later) - sample["end"]) * 1000)) if later else "never"
        print("OPS_DEPLOY_HANDOFF_FAILED packet=%s answer=%s waitedMs=%d nextGoodAnswerAfterMs=%s failed=%d of=%d" % (clean(path.parent.parent.name), clean(sample.get("status", sample.get("error", "unknown"))), round((sample["end"] - sample["start"]) * 1000), after, len(failed), len(requests)))
PY
}

disk_use_report() {
  local deploy_base="${HIMAWARI_OPS_DEPLOY_BASE:-}"
  [[ -n "$deploy_base" || -z "$lock_file" ]] || deploy_base="$(dirname "$lock_file")"
  [[ -n "$deploy_base" ]] || deploy_base=/var/lib/himawari-deploy
  "$python_bin" -I - "$disk_use_root" "$deploy_base" "$state_root" "$computers_config" "$disk_use_floor" "$docker_bin" <<'PY'
import json, os, re, shutil, subprocess, sys
from pathlib import Path
root, deploy_base, state_root, computers_config, floor, docker = sys.argv[1:7]
floor = int(floor)
clean = lambda value: re.sub(r"[^A-Za-z0-9._/@:+*-]", "?", str(value))[:200]
megabytes = lambda size: str(round(size / 1048576))
usage = shutil.disk_usage(root)
print("OPS_DISK_USE_ROOT total_mb=%s used_mb=%s free_mb=%s" % tuple(map(megabytes, usage)))
try:
    computers = json.loads(Path(computers_config).read_text()).get("stateDirectory")
except (OSError, ValueError):
    computers = None
private = [str(Path(state_root) / "workspace"), str(Path(state_root) / "jobs"), str(Path(state_root) / "state")] + ([str(Path(computers))] if computers else [])
def shown(path):
    for parent in private:
        if path.startswith(parent + "/"):
            return path[len(parent) + 1:].count("/") == 0
    return True
measured = subprocess.run(["nice", "-n", "19", "ionice", "-c", "3", "du", "-x", "-B1", "--max-depth=5", root], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace")
sizes = {}
for line in measured.stdout.splitlines():
    size, _, path = line.partition("\t")
    if size.isdigit():
        sizes[path] = int(size)
children = {}
for path in sizes:
    children[os.path.dirname(path)] = children.get(os.path.dirname(path), 0) + 1
large = [(size, path) for path, size in sizes.items() if size >= floor and shown(path)]
for size, path in sorted(large, reverse=True)[:150]:
    print("OPS_DISK_USE mb=%s folders=%d %s" % (megabytes(size), children.get(path, 0), clean(path)))
packets = Path(deploy_base) / "production"
parts = {}
for packet in packets.iterdir() if packets.is_dir() else []:
    for part in packet.iterdir() if packet.is_dir() and not packet.is_symlink() else []:
        found = subprocess.run(["du", "-s", "-x", "-B1", str(part)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout.split("\t")[0]
        if found.isdigit():
            total, count = parts.get(part.name, (0, 0))
            parts[part.name] = (total + int(found), count + 1)
for name, (total, count) in sorted(parts.items(), key=lambda item: -item[1][0])[:12]:
    print("OPS_DISK_USE_PACKETS mb=%s packets=%d %s" % (megabytes(total), count, clean(name)))
def folder_size(path):
    found = subprocess.run(["nice", "-n", "19", "ionice", "-c", "3", "du", "-s", "-x", "-B1", str(path)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout.split("\t")[0]
    return int(found) if found.isdigit() else 0
def data_folders(directory, label, alike=re.compile(r"\d{8}")):
    groups = {}
    for child in directory.iterdir() if directory.is_dir() and not directory.is_symlink() else []:
        name = re.sub(r"c[0-9a-f]{12}|\d{8}(T\d{6}(\d{3})?Z)?|(?<=schema)\d+", "*", child.name) if alike.search(child.name) else child.name
        size, count = groups.get(name, (0, 0))
        groups[name] = (size + folder_size(child), count + 1)
    for name, (size, count) in sorted(groups.items(), key=lambda item: (-item[1][0], item[0]))[:60]:
        print("OPS_DATA_FOLDER kb=%d count=%d %s/%s" % (size // 1024, count, label, clean(name)))
state = Path(state_root)
data_folders(state, clean(state))
data_folders(state / "state", clean(state / "state"))
data_folders(state / "state" / "data", clean(state / "state" / "data"))
for beside in sorted([*state.parent.glob(state.name + "-*"), *Path(computers_config).parent.parent.glob("himawari*")]):
    data_folders(beside, clean(beside))
if computers:
    for computer in sorted(Path(computers, "computers").glob("*")):
        if not (computer / "disk.img").exists() or folder_size(computer / "home") < floor:
            continue
        data_folders(computer, "computer:" + clean(computer.name))
        for folder in ("", "Default"):
            data_folders(computer / "home" / ".himawari" / "browser" / "profile" / folder, "browser-profile/" + folder)
def listed(label, *arguments):
    try:
        answer = subprocess.run([docker, *arguments], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=300)
    except (OSError, subprocess.TimeoutExpired) as error:
        print("%s unavailable %s" % (label, type(error).__name__))
        return
    if answer.returncode:
        print("%s unavailable exit=%d" % (label, answer.returncode))
    for line in answer.stdout.splitlines()[:120]:
        print("%s %s" % (label, re.sub(r"[^A-Za-z0-9 ._/@:+*%()<>=-]", "?", line)[:240]))
listed("OPS_DISK_USE_DOCKER", "system", "df", "--format", "type={{.Type}} total={{.TotalCount}} active={{.Active}} size={{.Size}} reclaimable={{.Reclaimable}}")
listed("OPS_DISK_USE_IMAGE", "image", "ls", "--format", "{{.Repository}}:{{.Tag}} id={{.ID}} size={{.Size}} created={{.CreatedAt}}")
listed("OPS_DISK_USE_CONTAINER", "ps", "--all", "--format", "image={{.Image}} state={{.State}} created={{.CreatedAt}}")
listed("OPS_DISK_USE_VOLUME", "volume", "ls", "--format", "{{.Name}}")
PY
}

deploy_host_report() {
  echo "OPS_DEPLOY_ACCOUNT $(id "$service_account" 2>&1 | cut -c1-200)"
  echo "OPS_DEPLOY_SYSTEM kernel=$(uname -r) machine=$(uname -m) os=$( (. /etc/os-release 2>/dev/null; echo "${ID:-unknown}-${VERSION_ID:-unknown}") ) systemd=$("$systemctl_bin" --version 2>/dev/null | head -1 | awk '{print $2}') node=$("$node_bin" --version 2>/dev/null || echo unavailable)"
  local key
  for key in kernel/apparmor_restrict_unprivileged_userns kernel/unprivileged_userns_clone user/max_user_namespaces; do
    echo "OPS_DEPLOY_SYSCTL $key=$(cat "/proc/sys/$key" 2>/dev/null || echo missing)"
  done
  local program
  for program in /usr/bin/setpriv /usr/sbin/runuser; do
    if [[ -e "$program" ]]; then
      echo "OPS_DEPLOY_PROGRAM $program $(stat -c '%U:%G %a' "$program") real=$(realpath "$program") version=$("$program" --version 2>/dev/null | head -1 | cut -c1-80)"
    else
      echo "OPS_DEPLOY_PROGRAM $program missing"
    fi
  done
  echo "OPS_DEPLOY_DOCKER_RUNSC path=$("$docker_bin" info --format '{{with index .Runtimes "runsc"}}{{.Path}}{{end}}' 2>/dev/null || echo unavailable)"
  local target
  for target in "$config_directory" "$config" "$config.next" "$state_root" "$state_root/state" "$state_root/state/data" "$state_root/state/deployment" "$state_root/state/secrets" "$state_root/state/runtime" "$state_root/state/authority.json" "$state_root/jobs" "$state_root/workspace" "$state_root/qualification" "$install_root" "$install_root/releases" "$install_root/operations" "$install_root/node" /run/himawari /var/log/himawari; do
    deploy_path "$target"
  done
  for target in "$config_directory" "$state_root" "$state_root/state" "$state_root/state/deployment" "$state_root/qualification" "$install_root" "$install_root/releases" "$install_root/operations"; do
    deploy_entries "$target"
  done
  echo "OPS_DEPLOY_UNIT $("$systemctl_bin" show "$unit" --no-pager -p FragmentPath -p DropInPaths -p User -p Group -p ActiveState -p Result 2>&1 | tr '\n' ' ' | cut -c1-600)"
  echo "OPS_DEPLOY_UNIT_START $("$systemctl_bin" show "$unit" --no-pager -p ExecStart 2>&1 | grep -oE 'argv\[\]=[^;]+' | head -1 | cut -c1-600)"
  echo "OPS_DEPLOY_DISK $(df -h --output=target,avail,pcent / "$state_root" "$install_root" 2>/dev/null | tail -n +2 | tr -s ' ' | tr '\n' ';')"
  deploy_storage_report
  handoff_failures_report
  if [[ -x "$node_bin" ]]; then
    (cd /tmp && "$node_bin" --no-warnings - "$config" "$state_root" <<'JS'
const { readFileSync, readdirSync, statSync } = require("node:fs");
const path = require("node:path");
const [configPath, stateRoot] = process.argv.slice(2);
const clean = (line) => line.replace(/[^A-Za-z0-9 ._:/'"()\[\]{},=<>@!-]/g, "?").slice(0, 300);
const shape = (value, depth) => {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value === null || typeof value !== "object") return typeof value;
  if (depth === 0) return `object(${Object.keys(value).length})`;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [clean(key).slice(0, 60), shape(value[key], depth - 1)]));
};
try {
  const configuration = JSON.parse(readFileSync(configPath, "utf8"));
  console.log(`OPS_DEPLOY_CONFIG_SHAPE ${JSON.stringify(shape({ ...configuration, runPolicy: undefined }, 1)).slice(0, 4000)}`);
  console.log(`OPS_DEPLOY_CONFIG_RUN_POLICY ${JSON.stringify(shape(configuration.runPolicy ?? null, 2)).slice(0, 6000)}`);
  const paths = new Set();
  const walk = (value, prefix, depth) => {
    if (depth > 8 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, `${prefix}[]`, depth + 1);
      return;
    }
    for (const key of Object.keys(value)) {
      const next = prefix ? `${prefix}.${clean(key).slice(0, 60)}` : clean(key).slice(0, 60);
      paths.add(next);
      walk(value[key], next, depth + 1);
    }
  };
  walk(configuration, "", 0);
  const listed = [...paths].sort();
  for (let index = 0; index < listed.length && index < 1200; index += 40) console.log(`OPS_DEPLOY_CONFIG_KEYS ${listed.slice(index, index + 40).join(" ")}`);
  const instruction = configuration?.runPolicy?.systemInstruction;
  console.log(typeof instruction === "string" ? `OPS_DEPLOY_SYSTEM_INSTRUCTION sha256=${require("node:crypto").createHash("sha256").update(instruction).digest("hex")} chars=${[...instruction].length}` : "OPS_DEPLOY_SYSTEM_INSTRUCTION absent");
} catch (error) {
  console.log(`OPS_DEPLOY_CONFIG_SHAPE unavailable ${error.code ?? error.name}`);
}
let evidence = [];
try {
  const newestFirst = readdirSync(stateRoot)
    .map((name) => {
      try {
        return { name, modified: statSync(path.join(stateRoot, name)).mtimeMs };
      } catch {
        return { name, modified: 0 };
      }
    })
    .sort((left, right) => right.modified - left.modified || left.name.localeCompare(right.name))
    .map((entry) => entry.name);
  evidence = [...newestFirst.filter((name) => /-evidence\.attempt-failed-[0-9TZ]+$/.test(name)).slice(0, 3), ...newestFirst.filter((name) => name.endsWith("-evidence"))];
} catch {}
if (evidence.length === 0) console.log("OPS_DEPLOY_EVIDENCE none");
const told = (text) => {
  const lines = String(text ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.filter((line) => /^[A-Za-z]*Error\b/.test(line) || line.startsWith("at ") || /^(code|operator|errno|syscall|path):/.test(line)).slice(0, 24).map(clean);
};
const namedCodes = (text) => [...new Set(String(text ?? "").split("\n").filter((line) => !/^\s*([+-]|actual:|expected:)/.test(line)).join("\n").match(/\b[A-Z]{2,}(?:_[A-Z]+)+\b/g) ?? [])].slice(0, 24);
for (const directory of evidence) {
  const root = path.join(stateRoot, directory);
  let names = [];
  try {
    names = readdirSync(root).sort();
  } catch (error) {
    console.log(`OPS_DEPLOY_EVIDENCE ${directory} unreadable ${error.code}`);
    continue;
  }
  console.log(`OPS_DEPLOY_EVIDENCE ${directory} files=${names.length}`);
  for (const name of names.slice(0, 120)) {
    const filename = path.join(root, name);
    let info;
    try {
      info = statSync(filename);
    } catch {
      continue;
    }
    console.log(`OPS_DEPLOY_EVIDENCE_FILE ${directory} ${clean(name)} bytes=${info.size} modified=${info.mtime.toISOString()}`);
    if (info.isFile() && name.endsWith("-journal.jsonl") && info.size <= 67108864) {
      const failed = [];
      for (const line of readFileSync(filename, "utf8").split("\n")) {
        let message;
        try {
          message = JSON.parse(JSON.parse(line).MESSAGE);
        } catch {
          continue;
        }
        if (message !== null && typeof message === "object" && /failed|failure|error|timeout|lost|quarantined|child_exit|retryable/i.test(String(message.event ?? "")))
          failed.push(Object.fromEntries(["component", "event", "name", "work", "code", "site", "reasonCode", "diagnosticCode", "errorCode", "phase", "step"].filter((key) => ["string", "number"].includes(typeof message[key])).map((key) => [key, message[key]])));
      }
      for (const event of failed.slice(0, 12)) console.log(`OPS_DEPLOY_JOURNAL_FAILURE ${directory} ${clean(name)} ${clean(JSON.stringify(event))}`);
      console.log(`OPS_DEPLOY_JOURNAL_FAILURES ${directory} ${clean(name)} count=${failed.length}`);
    }
    if (!info.isFile() || !name.endsWith(".json") || info.size > 4194304) continue;
    let record;
    try {
      record = JSON.parse(readFileSync(filename, "utf8"));
    } catch {
      continue;
    }
    if (record === null || typeof record !== "object") continue;
    if (Array.isArray(record.command) && "stderr" in record && (record.status !== 0 || record.signal))
      console.log(`OPS_DEPLOY_COMMAND_FAILED ${directory} ${clean(name)} ${JSON.stringify({ status: record.status, signal: record.signal ?? null, errorCode: record.errorCode ?? null, program: clean(String(record.command.slice(0, 5).join(" "))), stderrLines: String(record.stderr).split("\n").length, told: told(`${record.stderr}\n${record.stdout ?? ""}`), codes: namedCodes(`${record.stderr}\n${record.stdout ?? ""}`) })}`);
    for (const survey of Array.isArray(record.openFileSurveys) ? record.openFileSurveys : [])
      for (const holder of Array.isArray(survey?.holders) ? survey.holders.slice(0, 12) : [])
        console.log(`OPS_DEPLOY_STOP_LEFTOVER ${directory} ${clean(name)} ${clean(JSON.stringify({ pid: holder.pid, path: holder.path }))}`);
    const failure = record.failureDetail ?? record.failure ?? null;
    const errors = Array.isArray(record.errors) && record.errors.length > 0 ? record.errors.slice(0, 5) : null;
    if (failure !== null || errors !== null || record.status === "failed" || record.passed === false)
      console.log(`OPS_DEPLOY_STEP_FAILED ${directory} ${clean(name)} ${clean(JSON.stringify({ status: record.status ?? null, action: record.action ?? null, code: record.code ?? record.failureCode ?? null, failure, errors })).slice(0, 300)}`);
  }
}
JS
    ) 2>&1 | cut -c1-8000
  else
    echo "OPS_DEPLOY_CONFIG_SHAPE unavailable node=$node_bin"
  fi
}

run_timeline_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_TIMELINE unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$timeline_at" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const windowStart = process.argv[3] ? new Date(process.argv[3]).toISOString() : null;
const windowEnd = windowStart ? new Date(Date.parse(windowStart) + 3 * 3600 * 1000).toISOString() : null;
const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
const runs = windowStart
  ? all("SELECT id, thread_id, status, created_at, updated_at FROM runs WHERE created_at >= ? AND created_at < ? ORDER BY created_at LIMIT 40", windowStart, windowEnd)
  : all("SELECT id, thread_id, status, created_at, updated_at FROM runs WHERE created_at > ? ORDER BY created_at DESC LIMIT 3", since);
if (windowStart) {
  console.log(`OPS_TIMELINE_WINDOW ${JSON.stringify({ from: windowStart, to: windowEnd, runs: Array.isArray(runs) ? runs.length : runs })}`);
  console.log(`OPS_TIMELINE_WINDOW_SUBTHREADS ${JSON.stringify(all("SELECT thread_id, parent_thread_id, opened_by_run_id, status, result_ref IS NOT NULL AS has_result, created_at, updated_at FROM subthreads WHERE created_at >= ? AND created_at < ? ORDER BY created_at", windowStart, windowEnd))}`);
  console.log(`OPS_TIMELINE_WINDOW_EXCHANGES ${JSON.stringify(all("SELECT e.thread_id, e.direction, e.kind, e.created_at FROM subthread_exchanges e WHERE e.created_at >= ? AND e.created_at < ? ORDER BY e.created_at", windowStart, windowEnd))}`);
  console.log(`OPS_TIMELINE_WINDOW_MESSAGES ${JSON.stringify(all("SELECT m.thread_id, m.sequence, m.role, m.classification, m.committed_at, length(p.ciphertext) AS bytes FROM thread_messages m LEFT JOIN payloads p ON p.ref = m.content_ref WHERE m.committed_at >= ? AND m.committed_at < ? ORDER BY m.committed_at", windowStart, windowEnd))}`);
}
if (!Array.isArray(runs)) {
  console.log(`OPS_TIMELINE_RUNS ${JSON.stringify(runs)}`);
  process.exit(0);
}
const offset = (start, at) => (typeof at === "string" ? Date.parse(at) - start : null);
const timed = /(_at|At)$/u;
const kept = /^(sequence|ordinal|purpose|source|provider|model|model_ref|status|kind|operation|capability_ref|input_tokens|output_tokens|cache_read_tokens|cache_write_tokens|cache_reported|tool_call_id|data_classification|generation|origin|by_this_run|system_sha|tools_sha|thinking_level|answer_locale|tool_count|compacted|catalog)$/u;
const shape = (start, rows) =>
  Array.isArray(rows)
    ? rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).flatMap(([key, value]) =>
            timed.test(key) ? [[`${key}_ms`, offset(start, value)]] : kept.test(key) ? [[key, value]] : [],
          ),
        ),
      )
    : rows;
for (const run of runs) {
  const start = Date.parse(run.created_at);
  console.log(`OPS_TIMELINE_RUN ${JSON.stringify({ id: run.id, thread_id: run.thread_id, status: run.status, created_at: run.created_at, total_ms: offset(start, run.updated_at) })}`);
  const events = all("SELECT event_type, occurred_at FROM trace_events WHERE run_id = ? ORDER BY sequence", run.id);
  if (!Array.isArray(events)) console.log(`OPS_TIMELINE_EVENTS ${JSON.stringify(events)}`);
  else {
    const collapsed = [];
    for (const event of events) {
      const at = offset(start, event.occurred_at);
      const last = collapsed.at(-1);
      if (last && last[0] === event.event_type) {
        last[1] += 1;
        last[3] = at;
      } else collapsed.push([event.event_type, 1, at, at]);
    }
    console.log(`OPS_TIMELINE_EVENT_COUNT ${events.length}`);
    for (let index = 0; index < collapsed.length; index += 40)
      console.log(`OPS_TIMELINE_EVENTS ${JSON.stringify(collapsed.slice(index, index + 40))}`);
  }
  console.log(`OPS_TIMELINE_MODEL_USAGE ${JSON.stringify(shape(start, all("SELECT * FROM model_usage_observations WHERE run_id = ? ORDER BY occurred_at", run.id)))}`);
  console.log(`OPS_TIMELINE_MODEL_CALLS ${JSON.stringify(shape(start, all("SELECT * FROM model_invocation_identities WHERE run_id = ? ORDER BY sequence", run.id)))}`);
  console.log(`OPS_TIMELINE_PAYLOADS ${JSON.stringify(all("SELECT a.purpose, CASE WHEN a.operation_key LIKE 'runtime:%' THEN substr(a.operation_key, length('runtime:') + length(a.run_id) + 2, instr(substr(a.operation_key, length('runtime:') + length(a.run_id) + 2), ':') - 1) ELSE '' END AS kind, count(*) AS n, sum(length(p.ciphertext)) AS bytes, max(length(p.ciphertext)) AS max_bytes FROM run_payload_artifacts a JOIN payloads p ON p.ref = a.payload_ref WHERE a.run_id = ? GROUP BY 1, 2 ORDER BY bytes DESC", run.id))}`);
  console.log(`OPS_TIMELINE_THREAD ${JSON.stringify(all("SELECT count(*) AS runs, (SELECT count(*) FROM trace_events t WHERE t.thread_id = ?) AS trace_events, (SELECT count(*) FROM thread_messages m WHERE m.thread_id = ?) AS messages FROM runs WHERE thread_id = ?", run.thread_id, run.thread_id, run.thread_id))}`);
  console.log(`OPS_TIMELINE_PROMPT_BUNDLES ${JSON.stringify(shape(start, all("SELECT generation, origin, created_at, superseded_at, created_by_run_id = ? AS by_this_run, substr(system_prompt_sha256, 1, 12) AS system_sha, substr(tools_sha256, 1, 12) AS tools_sha, json_extract(identity_json, '$.modelRef') AS model_ref, json_extract(identity_json, '$.thinkingLevel') AS thinking_level, json_extract(identity_json, '$.answerLocale') AS answer_locale, json_array_length(identity_json, '$.toolNames') AS tool_count, json_extract(identity_json, '$.compactionId') IS NOT NULL AS compacted, substr(json_extract(identity_json, '$.promptCatalogVersion'), 1, 12) AS catalog FROM thread_prompt_bundles WHERE thread_id = ? ORDER BY generation DESC LIMIT 6", run.id, run.thread_id)))}`);
  console.log(`OPS_TIMELINE_SUBTHREADS ${JSON.stringify(shape(start, all("SELECT status, created_at FROM subthreads WHERE created_at >= ? AND created_at <= ? ORDER BY created_at", run.created_at, run.updated_at)))}`);
}
const phases = all(
  "SELECT r.id, r.status, r.created_at, r.updated_at, f.first_text_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'memory.query') AS query_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'memory.candidates') AS candidates_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'memory.selection') AS picked_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'context.formed') AS formed_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.model_started') AS model_at, (SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.provider_observation') AS request_at, (SELECT occurred_at FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.provider_observation' ORDER BY sequence LIMIT 1 OFFSET 1) AS response_at, (SELECT occurred_at FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.provider_observation' AND t.sequence > (SELECT max(sequence) FROM trace_events w WHERE w.run_id = r.id AND w.event_type = 'runtime.tool_result') ORDER BY sequence LIMIT 1 OFFSET 1) AS answer_at, (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) AS tools, (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id AND t.occurred_at <= coalesce(f.first_text_at, r.updated_at)) AS tools_before_text, (SELECT count(*) FROM model_usage_observations u WHERE u.run_id = r.id AND u.purpose = 'chat' AND u.occurred_at <= coalesce(f.first_text_at, r.updated_at)) AS calls_before_text, (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.history_recovered') AS conversation_recoveries, (SELECT json_array(u.input_tokens, u.cache_read_tokens, u.output_tokens) FROM model_usage_observations u WHERE u.run_id = r.id AND u.purpose = 'chat' ORDER BY u.occurred_at LIMIT 1) AS first_call, (SELECT json_group_array(json_array(i.source, CAST(round((julianday(i.started_at) - julianday(r.created_at)) * 86400000) AS INTEGER), CAST(round((julianday(i.settled_at) - julianday(i.started_at)) * 86400000) AS INTEGER))) FROM model_invocation_identities i WHERE i.run_id = r.id AND i.started_at <= coalesce((SELECT min(occurred_at) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.model_started'), r.updated_at)) AS before_model FROM runs r LEFT JOIN run_first_text_observations f ON f.run_id = r.id WHERE r.created_at > ? ORDER BY r.created_at",
  new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
);
const starts = all("SELECT s.run_id, s.waited_for_run_id, s.started_at FROM run_starts s JOIN runs r ON r.id = s.run_id WHERE r.created_at > ?", new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
const startOf = new Map(Array.isArray(starts) ? starts.map((row) => [row.run_id, row]) : []);
const stood = (start, run) => {
  const own = startOf.get(run.id);
  if (!own) return {};
  const ended = ["completed", "failed", "cancelled"].includes(run.status);
  return { waited_ms: offset(start, own.started_at ?? (ended ? run.updated_at : new Date().toISOString())), waited_for: own.waited_for_run_id?.slice(0, 22) ?? null };
};
if (!Array.isArray(phases)) console.log(`OPS_TIMELINE_PHASE ${JSON.stringify(phases)}`);
else
  for (const run of phases) {
    const start = Date.parse(run.created_at);
    console.log(`OPS_TIMELINE_PHASE ${JSON.stringify({ id: run.id.slice(0, 22), status: run.status, created_at: run.created_at, query_ms: offset(start, run.query_at), pick_ms: offset(Date.parse(run.candidates_at), run.picked_at), picked_ms: offset(start, run.picked_at), formed_ms: offset(start, run.formed_at), model_ms: offset(start, run.model_at), request_ms: offset(start, run.request_at), response_ms: offset(start, run.response_at), first_text_ms: offset(start, run.first_text_at), answer_ms: offset(start, run.answer_at), total_ms: offset(start, run.updated_at), tools: run.tools, tools_before_text: run.tools_before_text, calls_before_text: run.calls_before_text, conversation_recoveries: run.conversation_recoveries, first_call: run.first_call ? JSON.parse(run.first_call) : null, before_model: run.before_model ? JSON.parse(run.before_model) : [], ...stood(start, run) })}`);
  }
const wordsSaid = all(
  "SELECT w.message_id, w.job_run_id, w.meant, w.said_at, w.held_at, w.heard_at, r.status AS job_status FROM owner_word_receipts w JOIN runs r ON r.id = w.job_run_id WHERE w.said_at > ? ORDER BY w.said_at",
  new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
);
if (!Array.isArray(wordsSaid)) console.log(`OPS_TIMELINE_WORDS ${JSON.stringify(wordsSaid)}`);
else {
  const readAt = new Date().toISOString();
  for (const words of wordsSaid) {
    const said = Date.parse(words.said_at);
    console.log(`OPS_TIMELINE_WORDS ${JSON.stringify({ message: words.message_id.slice(0, 24), job: words.job_run_id.slice(0, 22), meant: words.meant, said_at: words.said_at, held: words.held_at !== null, heard_ms: offset(said, words.heard_at), so_far_ms: offset(said, readAt), job_status: words.job_status })}`);
  }
}
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const contextCalls = all(
  "SELECT u.run_id, u.input_tokens, u.cache_read_tokens, u.occurred_at, q.parts FROM model_request_parts q JOIN model_usage_observations u ON u.run_id = q.run_id AND u.invocation_id = q.invocation_id WHERE u.purpose = 'chat' AND q.parts IS NOT NULL AND u.occurred_at > ? ORDER BY u.occurred_at",
  new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
);
if (!Array.isArray(contextCalls)) console.log(`OPS_CONTEXT_PARTS ${JSON.stringify(contextCalls)}`);
else {
  const firstPerRun = new Map();
  for (const call of contextCalls) if (!firstPerRun.has(call.run_id)) firstPerRun.set(call.run_id, call);
  const calls = [...firstPerRun.values()];
  const middle = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  };
  const sums = new Map();
  const add = (key, run, weight) => {
    const entry = sums.get(key) ?? new Map();
    entry.set(run, (entry.get(run) ?? 0) + weight);
    sums.set(key, entry);
  };
  const label = (value) => (/^[\p{L}\p{N} ._:-]{1,60}$/u.test(String(value)) ? String(value) : "other");
  const totals = [];
  for (const call of calls) {
    const parts = (parsed(call.parts) ?? []).map((row) => (Array.isArray(row) ? { section: row[0], kind: row[1], name: row[2], weight: row[3] } : row));
    let total = 0;
    for (const part of parts) {
      const weight = Number(part.weight) || 0;
      total += weight;
      add(`section ${label(part.section)}`, call.run_id, weight);
      add(`kind ${label(part.section)} ${label(part.kind)}`, call.run_id, weight);
      if (part.kind === "tool_result" || part.kind === "tool_call" || part.section === "material" || part.section === "system") add(`name ${label(part.section)} ${label(part.kind)} ${label(part.name)}`, call.run_id, weight);
    }
    totals.push(total);
  }
  console.log(`OPS_CONTEXT_CALLS ${JSON.stringify({ runs: calls.length, estimated_median: middle(totals), input_tokens_median: middle(calls.map((call) => call.input_tokens)), cache_read_median: middle(calls.map((call) => call.cache_read_tokens)) })}`);
  const rows = [...sums].map(([key, perRun]) => {
    const values = calls.map((call) => perRun.get(call.run_id) ?? 0);
    return { key, mean: Math.round(values.reduce((a, b) => a + b, 0) / Math.max(calls.length, 1)), median: middle(values) };
  });
  for (const row of rows.sort((a, b) => b.mean - a.mean).slice(0, 80)) console.log(`OPS_CONTEXT_PART ${row.key} mean=${row.mean} median=${row.median}`);
}
JS
  ) 2>&1 | cut -c1-12000
  "$journalctl_bin" -u "$unit" --since "24 hours ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"run.timing"' | tail -40 | (cd /tmp && "$node_bin" -e '
for (const line of require("node:fs").readFileSync(0, "utf8").split("\n")) {
  let timing;
  try {
    timing = JSON.parse(line.slice(line.indexOf("{")));
  } catch {
    continue;
  }
  const number = (name) => (Number.isFinite(timing[name]) ? timing[name] : null);
  const spans = Object.keys(timing)
    .filter((name) => /^[a-z_]+\.[a-z_]+\.n$/.test(name))
    .map((name) => name.slice(0, -2))
    .map((name) => [name, ...["n", "ms", "max", "at", "end"].map((part) => number(`${name}.${part}`))])
    .sort((a, b) => a[4] - b[4]);
  console.log(`OPS_TIMELINE_SPANS ${JSON.stringify({ id: String(timing.runId).replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 22), total: number("totalMs"), spans })}`);
}') 2>&1 | cut -c1-4000 || true
}

run_steps_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_RUNSTEPS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const since = new Date(Date.now() - 96 * 3600 * 1000).toISOString();
console.log(`OPS_RUNSTEPS_SINCE ${since}`);
const rows = all(`SELECT r.id, substr(r.thread_id, -6) AS thread, r.status, r.created_at,
  (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.tool_intent') AS intents,
  (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.tool_result') AS results,
  (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id AND t.event_type = 'runtime.message') AS messages,
  (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id AND t.event_type IN ('runtime.tool_intent', 'runtime.tool_result', 'runtime.message') AND (t.payload_ref IS NULL OR NOT EXISTS (SELECT 1 FROM payloads p WHERE p.ref = t.payload_ref))) AS unreadable,
  (SELECT count(*) FROM trace_events t WHERE t.run_id = r.id) AS events,
  (SELECT max(length(t.id)) FROM trace_events t WHERE t.run_id = r.id) AS longest_event_id,
  (SELECT length(p.ciphertext) FROM thread_messages m JOIN payloads p ON p.ref = m.content_ref WHERE m.run_id = r.id AND m.role = 'owner' ORDER BY m.sequence LIMIT 1) AS asked_bytes
  FROM runs r WHERE r.created_at > ? ORDER BY r.created_at`, since);
if (!Array.isArray(rows)) console.log(`OPS_RUNSTEPS ${JSON.stringify(rows)}`);
else for (let index = 0; index < rows.length; index += 20) console.log(`OPS_RUNSTEPS ${JSON.stringify(rows.slice(index, index + 20))}`);
const { createHash } = require("node:crypto");
const hashed = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
const files = all(`SELECT a.run_id, substr(a.thread_id, -6) AS thread, a.tool_call_id, a.source, a.path, a.size_bytes, a.version, a.sha256, a.copy_ref IS NOT NULL AS copied, a.deleted_at, a.created_at
  FROM thread_artifacts a WHERE a.created_at > ? ORDER BY a.created_at`, since);
if (!Array.isArray(files)) console.log(`OPS_RUNSTEPS_FILES ${JSON.stringify(files)}`);
else for (const file of files)
  console.log(`OPS_RUNSTEPS_FILES ${JSON.stringify({ run: file.run_id, thread: file.thread, call: hashed(file.tool_call_id), source: file.source, path: hashed(file.path), name: hashed(file.path.split("/").at(-1)), bytes: file.size_bytes, version: file.version, content: file.sha256 ? file.sha256.slice(0, 12) : null, copied: file.copied, deletedAt: file.deleted_at, createdAt: file.created_at })}`);
const said = all(`SELECT m.run_id, substr(m.thread_id, -6) AS thread, m.sequence, m.role, m.internal, m.message_status AS status, m.committed_at
  FROM thread_messages m WHERE m.committed_at > ? AND m.role = 'agent' AND m.run_id IN (SELECT run_id FROM thread_artifacts WHERE created_at > ?) ORDER BY m.thread_id, m.sequence`, since, since);
if (!Array.isArray(said)) console.log(`OPS_RUNSTEPS_SAID ${JSON.stringify(said)}`);
else for (let index = 0; index < said.length; index += 40) console.log(`OPS_RUNSTEPS_SAID ${JSON.stringify(said.slice(index, index + 40))}`);
JS
  ) 2>&1 | cut -c1-12000
}

task_tree_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_TREE unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
console.log(`OPS_TREE_SUBTHREADS ${JSON.stringify(all("SELECT substr(s.thread_id, 1, 26) AS thread, s.depth, s.status, s.parent_thread_id IN (SELECT thread_id FROM main_threads) AS parent_is_main, substr(s.opened_by_run_id, 1, 18) AS opened_by, s.opened_by_run_id LIKE 'run:inbox:%' AS opened_by_inbox, (SELECT count(*) FROM thread_messages m WHERE m.run_id = s.opened_by_run_id AND m.role = 'owner') AS opener_owner_messages, (SELECT min(m.sequence) FROM thread_messages m WHERE m.run_id = s.opened_by_run_id AND m.role = 'owner') AS opener_owner_sequence, s.result_ref IS NOT NULL AS has_result, s.created_at, s.updated_at FROM subthreads s ORDER BY s.created_at"))}`);
console.log(`OPS_TREE_SUBTHREAD_STATE ${JSON.stringify(all("SELECT substr(s.thread_id, 1, 26) AS thread, s.status, (SELECT count(*) FROM runs r WHERE r.thread_id = s.thread_id) AS runs, (SELECT r.status FROM runs r WHERE r.thread_id = s.thread_id ORDER BY r.created_at DESC LIMIT 1) AS last_run_status, (SELECT json_group_array(json_object('status', t.status, 'created_by', t.created_by, 'next_at', t.next_at, 'run_count', t.run_count)) FROM subthread_timers t WHERE t.thread_id = s.thread_id) AS timers, (SELECT json_group_array(json_object('kind', e.source_kind, 'ref', substr(e.source_ref, 1, instr(e.source_ref, ':') - 1), 'status', e.status, 'outcome', e.outcome, 'reason', e.reason_code, 'attempts', e.attempts, 'at', e.created_at)) FROM inbox_events e WHERE e.thread_id = s.thread_id OR e.source_ref LIKE '%' || s.thread_id || '%') AS inbox FROM subthreads s ORDER BY s.created_at"))}`);
console.log(`OPS_TREE_OWN_WORK ${JSON.stringify(all("SELECT substr(s.created_at, 1, 10) AS day, sum(s.depth = 1) AS opened, sum(s.depth = 1 AND s.started_by = 'owner') AS owner_asked, sum(s.depth = 1 AND s.status = 'open') AS open, sum(s.depth = 1 AND s.status = 'returned') AS returned, sum(s.depth = 1 AND s.status = 'stopped') AS stopped, sum(s.depth = 1 AND EXISTS (SELECT 1 FROM inbox_events e WHERE e.subthread_id = s.thread_id AND e.thread_id IS NULL AND e.outcome = 'told')) AS told, sum(s.depth = 1 AND EXISTS (SELECT 1 FROM inbox_events e WHERE e.subthread_id = s.thread_id AND e.thread_id IS NULL AND e.outcome = 'silent')) AS silent, sum((SELECT coalesce(sum(a.spent_cost_micros + a.reserved_cost_micros), 0) FROM model_budget_accounts a JOIN runs r ON r.id = coalesce(a.run_id, a.title_run_id) WHERE r.thread_id = s.thread_id AND a.parent_kind IN ('run', 'thread-title'))) AS spent_micros FROM subthreads s WHERE s.basis_ref IS NOT NULL GROUP BY 1 ORDER BY 1"))}`);
console.log(`OPS_TREE_OWNER_MESSAGES ${JSON.stringify(all("SELECT m.thread_id IN (SELECT thread_id FROM main_threads) AS main, count(*) AS n, sum(m.run_id IS NULL) AS without_run, min(m.committed_at) AS first, max(m.committed_at) AS last FROM thread_messages m WHERE m.role = 'owner' GROUP BY 1"))}`);
console.log(`OPS_TREE_MAIN_RUNS_BY_DAY ${JSON.stringify(all("SELECT substr(r.created_at, 1, 10) AS day, count(*) AS runs, sum(r.id LIKE 'run:inbox:%') AS inbox_runs, sum((SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) >= 5) AS runs_5_tools, sum((SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) >= 15) AS runs_15_tools, max((SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id)) AS most_tools, sum((SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id AND t.tool LIKE 'subthread%') > 0) AS runs_subthread_tools FROM runs r WHERE r.thread_id IN (SELECT thread_id FROM main_threads) AND r.created_at >= '2026-12-01' GROUP BY 1 ORDER BY 1"))}`);
console.log(`OPS_TREE_SUBTHREAD_TOOLS ${JSON.stringify(all("SELECT substr(t.occurred_at, 1, 10) AS day, t.tool, t.outcome, r.thread_id IN (SELECT thread_id FROM main_threads) AS in_main, count(*) AS n FROM tool_call_observations t LEFT JOIN runs r ON r.id = t.run_id WHERE t.tool LIKE 'subthread%' OR t.tool LIKE 'result_board%' OR t.tool = 'main_thread_notify' GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4"))}`);
console.log(`OPS_TREE_TOOLS_SINCE ${JSON.stringify(all("SELECT min(occurred_at) AS first, max(occurred_at) AS last, count(*) AS n FROM tool_call_observations"))}`);
console.log(`OPS_TREE_ROUND_TITLES ${JSON.stringify(all("SELECT (SELECT count(*) FROM round_titles) AS titled, (SELECT count(DISTINCT m.run_id) FROM thread_messages m WHERE m.role = 'owner' AND m.internal = 0 AND m.message_status = 'committed' AND m.run_id IS NOT NULL AND m.thread_id IN (SELECT thread_id FROM main_threads)) AS main_rounds, (SELECT count(DISTINCT m.run_id) FROM thread_messages m WHERE m.role = 'owner' AND m.internal = 0 AND m.message_status = 'committed' AND m.run_id IS NOT NULL AND m.thread_id IN (SELECT thread_id FROM main_threads) AND NOT EXISTS (SELECT 1 FROM round_titles t WHERE t.run_id = m.run_id)) AS untitled, (SELECT min(created_at) FROM round_titles) AS first, (SELECT max(created_at) FROM round_titles) AS last"))}`);
console.log(`OPS_TREE_HEAVY_MAIN_RUNS ${JSON.stringify(all("SELECT substr(r.id, 1, 18) AS run, r.status, r.created_at, r.updated_at, (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) AS tools, (SELECT group_concat(tool || ':' || n) FROM (SELECT t.tool, count(*) AS n FROM tool_call_observations t WHERE t.run_id = r.id GROUP BY t.tool ORDER BY n DESC LIMIT 6)) AS top_tools FROM runs r WHERE r.thread_id IN (SELECT thread_id FROM main_threads) AND (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) >= 8 ORDER BY r.created_at DESC LIMIT 25"))}`);
JS
  ) 2>&1 | cut -c1-16000
}

tool_context_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_TOOLCTX unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" "${tool_context_since:-}" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    console.log(`OPS_TOOLCTX_ERROR ${JSON.stringify(error.message)}`);
    return [];
  }
};
const since = process.argv[3] ? new Date(process.argv[3]).toISOString() : new Date(Date.now() - 30 * 86400 * 1000).toISOString();
console.log(`OPS_TOOLCTX_SINCE ${since}`);
if (database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'product_state_records'").get())
  console.log(`OPS_TOOLCTX_REPLY_OPTIONS ${JSON.stringify(all("SELECT substr(datetime(json_extract(value_json, '$.createdAt'), '+9 hours'), 1, 10) AS day, json_array_length(value_json, '$.items') AS options, count(*) AS sets, count(json_extract(value_json, '$.decline')) AS own_decline FROM product_state_records WHERE key LIKE 'message-options:set:%' AND json_extract(value_json, '$.createdAt') >= ? GROUP BY 1, 2 ORDER BY 1, 2", since))}`);
const quantiles = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, p10: at(0.1), p50: at(0.5), p90: at(0.9), max: sorted[sorted.length - 1] };
};
const calls = all("SELECT u.owner_id, u.agent_id, u.run_id, u.invocation_id, u.model, u.occurred_at, u.input_tokens, u.cache_read_tokens, p.parts FROM model_usage_observations u JOIN model_request_parts p ON p.owner_id = u.owner_id AND p.agent_id = u.agent_id AND p.run_id = u.run_id AND p.invocation_id = u.invocation_id WHERE u.purpose = 'chat' AND u.occurred_at >= ? AND p.parts IS NOT NULL ORDER BY u.occurred_at", since);
const sectionTotals = new Map();
const historyKinds = new Map();
const toolCounts = [];
const ratios = [];
const buckets = new Map();
const toolSets = new Map();
const materialRuns = new Set();
const seenDigests = new Map();
const materialKinds = new Map();
const previousRound = new Map();
const previousInRun = new Map();
const appendedTools = new Map();
let latest = null;
for (const call of calls) {
  let parts;
  try {
    parts = JSON.parse(call.parts);
  } catch {
    continue;
  }
  if (!Array.isArray(parts)) continue;
  parts = parts.map((part) => (Array.isArray(part) ? { section: part[0], kind: part[1], name: part[2], weight: part[3], digest: part[4] } : part));
  if (!materialRuns.has(call.run_id)) {
    materialRuns.add(call.run_id);
    const owner = `${call.owner_id}\u0000${call.agent_id}`;
    const seen = seenDigests.get(owner) ?? new Set();
    seenDigests.set(owner, seen);
    for (const part of parts) {
      if (part.section !== "material") continue;
      const entry = materialKinds.get(part.kind) ?? { runs: 0, weight: 0, repeatedWeight: 0, sameAsLastWeight: 0, digests: new Set(), sizes: [] };
      entry.runs += 1;
      entry.weight += part.weight;
      entry.sizes.push(part.weight);
      if (part.digest !== undefined && seen.has(part.digest)) entry.repeatedWeight += part.weight;
      if (part.digest !== undefined && (previousRound.get(owner)?.has(part.digest) ?? false)) entry.sameAsLastWeight += part.weight;
      if (part.digest !== undefined) entry.digests.add(part.digest);
      materialKinds.set(part.kind, entry);
    }
    const round = new Set();
    for (const part of parts) if (part.section === "material" && part.digest !== undefined) round.add(part.digest);
    for (const digest of round) seen.add(digest);
    previousRound.set(owner, round);
  }
  const runKey = `${call.owner_id}\u0000${call.agent_id}\u0000${call.run_id}`;
  const before = previousInRun.get(runKey);
  const appended = parts.filter((part) => part.section !== "tools" && part.kind === "tool").length;
  if (before !== undefined && before.model === call.model && appended > before.appended) {
    const seconds = Math.round((Date.parse(call.occurred_at) - Date.parse(before.at)) / 1000);
    const list = appendedTools.get(call.model) ?? [];
    list.push([call.occurred_at, seconds, before.input, call.input_tokens, call.cache_read_tokens]);
    appendedTools.set(call.model, list);
  }
  previousInRun.set(runKey, { model: call.model, at: call.occurred_at, input: call.input_tokens, appended });
  const sums = {};
  const kinds = {};
  const tools = [];
  for (const part of parts) {
    sums[part.section] = (sums[part.section] ?? 0) + part.weight;
    if (part.section === "history") kinds[part.kind] = (kinds[part.kind] ?? 0) + part.weight;
    if (part.section === "tools") tools.push([part.name, part.weight]);
  }
  const estimate = Object.values(sums).reduce((sum, value) => sum + value, 0);
  for (const [section, value] of Object.entries(sums)) {
    const list = sectionTotals.get(section) ?? [];
    list.push(value);
    sectionTotals.set(section, list);
  }
  for (const [kind, value] of Object.entries(kinds)) {
    const list = historyKinds.get(kind) ?? [];
    list.push(value);
    historyKinds.set(kind, list);
  }
  toolCounts.push(tools.length);
  const toolKey = tools.map(([name]) => name).sort().join(",");
  const set = toolSets.get(toolKey) ?? { tools: tools.length, n: 0, first: call.occurred_at, last: call.occurred_at };
  set.n += 1;
  set.last = call.occurred_at;
  toolSets.set(toolKey, set);
  if (call.input_tokens > 0) ratios.push(Math.round((100 * estimate) / call.input_tokens));
  const bucket = estimate < 50000 ? "<50k" : estimate < 100000 ? "50k-100k" : estimate < 130000 ? "100k-130k" : estimate < 150000 ? "130k-150k" : ">=150k";
  buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  if (tools.length > 0) latest = { at: call.occurred_at, model: call.model, input: call.input_tokens, cacheRead: call.cache_read_tokens, estimate, tools };
}
console.log(`OPS_TOOLCTX_CALLS_READ ${JSON.stringify({ since, chatCallsWithParts: calls.length })}`);
console.log(`OPS_TOOLCTX_SECTIONS ${JSON.stringify(Object.fromEntries([...sectionTotals].map(([section, values]) => [section, quantiles(values)])))}`);
console.log(`OPS_TOOLCTX_MATERIAL_KINDS ${JSON.stringify(Object.fromEntries([...materialKinds].map(([kind, { sizes, digests, ...entry }]) => [kind, { ...entry, distinct: digests.size, size: quantiles(sizes) }])))}`);
console.log(`OPS_TOOLCTX_HISTORY_KINDS ${JSON.stringify(Object.fromEntries([...historyKinds].map(([kind, values]) => [kind, quantiles(values)])))}`);
console.log(`OPS_TOOLCTX_ESTIMATE_PER_100_REAL ${JSON.stringify(quantiles(ratios))}`);
console.log(`OPS_TOOLCTX_SIZE_BUCKETS ${JSON.stringify(Object.fromEntries(buckets))}`);
console.log(`OPS_TOOLCTX_TOOL_COUNTS ${JSON.stringify(quantiles(toolCounts))}`);
console.log(`OPS_TOOLCTX_TOOL_SETS ${JSON.stringify([...toolSets.values()])}`);
for (const [model, list] of appendedTools)
  console.log(`OPS_TOOLCTX_APPENDED ${JSON.stringify({ model, n: list.length, columns: ["at", "secondsAfterPrevious", "previousInput", "input", "cacheRead"], latest: list.slice(-25) })}`);
if (latest) {
  const { tools, ...rest } = latest;
  console.log(`OPS_TOOLCTX_LATEST ${JSON.stringify(rest)}`);
  console.log(`OPS_TOOLCTX_DEFINED ${JSON.stringify([...tools].sort((a, b) => b[1] - a[1]))}`);
}
const runs = all("SELECT count(DISTINCT run_id) AS n FROM model_usage_observations WHERE purpose = 'chat' AND occurred_at >= ?", since)[0]?.n ?? 0;
const used = all("SELECT tool, count(*) AS calls, count(DISTINCT run_id) AS runs, sum(outcome = 'failed') AS failed, min(occurred_at) AS first_at, max(occurred_at) AS last_at FROM tool_call_observations WHERE occurred_at >= ? AND run_id IN (SELECT run_id FROM model_usage_observations WHERE purpose = 'chat' AND occurred_at >= ?) GROUP BY tool ORDER BY runs DESC, calls DESC", since, since);
console.log(`OPS_TOOLCTX_RUNS ${JSON.stringify({ chatRuns: runs, runsWithTools: all("SELECT count(DISTINCT run_id) AS n FROM tool_call_observations WHERE occurred_at >= ? AND run_id IN (SELECT run_id FROM model_usage_observations WHERE purpose = 'chat' AND occurred_at >= ?)", since, since)[0]?.n ?? 0 })}`);
console.log(`OPS_TOOLCTX_USED ${JSON.stringify(used)}`);
JS
  ) 2>&1 | cut -c1-30000
}

rule_book_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_RULES unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
console.log(`OPS_RULES_BOOK ${JSON.stringify(all("SELECT json_extract(parameters, '$.type') AS type, status, suspend_reason, substr(source, 1, instr(source || ':', ':') - 1) AS source_kind, source_memory_id IS NOT NULL AS has_memory, count(*) AS n, min(updated_at) AS first_at, max(updated_at) AS last_at FROM rule_book_rules GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5"))}`);
console.log(`OPS_RULES_HISTORY ${JSON.stringify(all("SELECT json_extract(parameters, '$.type') AS type, status, change_reason, count(*) AS n, min(changed_at) AS first_at, max(changed_at) AS last_at FROM rule_book_history GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"))}`);
console.log(`OPS_RULES_MEMORY_CATEGORIES ${JSON.stringify(all("SELECT category, status, tentative, inference, count(*) AS n, min(recorded_at) AS first_at, max(recorded_at) AS last_at FROM memory_records GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4"))}`);
console.log(`OPS_RULES_TOOLS ${JSON.stringify(all("SELECT substr(occurred_at, 1, 10) AS day, tool, outcome, count(*) AS n FROM tool_call_observations WHERE tool LIKE 'rule%' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"))}`);
console.log(`OPS_RULES_TOOLS_SINCE ${JSON.stringify(all("SELECT min(occurred_at) AS first, max(occurred_at) AS last, count(*) AS n FROM tool_call_observations"))}`);
console.log(`OPS_RULES_LEDGER ${JSON.stringify(all("SELECT capability_ref, basis, state, count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM action_ledger WHERE capability_ref LIKE 'rule.%' OR basis = 'rule' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"))}`);
console.log(`OPS_RULES_REMINDERS ${JSON.stringify(all("SELECT created_by, status, repeat, remind_at, created_at FROM memory_reminders WHERE status = 'scheduled' ORDER BY remind_at LIMIT 40"))}`);
console.log(`OPS_RULES_REMINDER_CREATORS ${JSON.stringify(all("SELECT created_by, status, count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM memory_reminders GROUP BY 1, 2 ORDER BY 1, 2"))}`);
JS
  ) 2>&1 | cut -c1-16000
}

memory_tentative_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_MEMTENT unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const rowsOf = (value) => (Array.isArray(value) ? value : []);
const originName = (value) => (/^[A-Za-z0-9_.:-]{1,80}$/u.test(value) ? value.replace(/[0-9a-f]{12,}/gu, "id") : "other");
const inView = ({ id, source_thread_id: thread, recorded_at: recordedAt }) => {
  const written = rowsOf(all("SELECT h.source_thread_id AS thread, h.occurred_at AS at, h.content_ref = m.content_ref AS same FROM memory_history_events h JOIN memory_records m ON m.id = h.memory_id WHERE h.memory_id = ? ORDER BY same DESC, h.occurred_at LIMIT 1", id))[0];
  const [from, at] = [written?.thread ?? thread, written?.at ?? recordedAt];
  const last = rowsOf(all("SELECT max(sequence) AS sequence FROM thread_messages WHERE thread_id = ? AND committed_at <= ?", from, at))[0]?.sequence ?? 0;
  const said = rowsOf(all("SELECT m.sequence, m.committed_at AS at, length(p.ciphertext) AS bytes FROM thread_messages m LEFT JOIN payloads p ON p.ref = m.content_ref WHERE m.thread_id = ? AND m.sequence <= ? AND m.sequence > ? AND m.role = 'owner' AND m.internal = 0 AND m.message_status = 'committed' AND m.id NOT LIKE 'message:inbox:%' ORDER BY m.sequence DESC", from, last, last - 200));
  const minutes = (moment) => Math.round((Date.parse(at) - Date.parse(moment)) / 60000);
  return { same_text: written?.same ?? null, owner_messages: said.length, within_day: said.filter(({ at: moment }) => minutes(moment) <= 1440).length, nearest: said.slice(0, 6).map(({ at: moment, bytes }) => ({ minutes: minutes(moment), bytes })) };
};
const memories = all("SELECT id, category, inference, evidence_verified, confidence_permille, policy_version, revision, recorded_at, updated_at, superseded_by IS NOT NULL AS superseded, last_used_at, source_thread_id FROM memory_records WHERE status = 'active' AND tentative = 1 ORDER BY recorded_at");
if (!Array.isArray(memories)) console.log(`OPS_MEMTENT_RECORD ${JSON.stringify(memories)}`);
for (const [index, memory] of rowsOf(memories).entries()) {
  const sources = rowsOf(all("SELECT source_type, source_id FROM memory_provenance WHERE memory_id = ?", memory.id));
  const external = sources.filter(({ source_id: id }) => id.startsWith("external-content:"));
  const history = all("SELECT kind, occurred_at, quote_ref IS NOT NULL AS quoted FROM memory_history_events WHERE memory_id = ? ORDER BY occurred_at", memory.id);
  const thread = rowsOf(all("SELECT origin, status FROM threads WHERE id = ?", memory.source_thread_id))[0] ?? null;
  const { id, source_thread_id: _thread, ...plain } = memory;
  const origin = rowsOf(all("SELECT origin FROM memory_records WHERE id = ?", memory.id))[0]?.origin ?? null;
  console.log(`OPS_MEMTENT_RECORD ${JSON.stringify({ n: index + 1, origin, in_view: inView(memory), id_kind: id.split(":").slice(0, 2).join(":"), ...plain, source_kinds: [...new Set(sources.map(({ source_type: type, source_id: ref }) => `${type}:${ref.split(":")[0].slice(0, 24)}`))].sort(), external_origins: [...new Set(external.map(({ source_id: ref }) => originName(ref.slice(ref.lastIndexOf("|") + 1))))].sort(), thread, history })}`);
}
console.log(`OPS_MEMTENT_GROUPS ${JSON.stringify(all("SELECT m.policy_version, m.status, m.tentative, m.inference, m.evidence_verified, EXISTS (SELECT 1 FROM memory_provenance p WHERE p.memory_id = m.id AND p.source_id LIKE 'external-content:%') AS external, count(*) AS n, min(m.recorded_at) AS first_at, max(m.recorded_at) AS last_at FROM memory_records m GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 2, 3, 4, 5, 6"))}`);
console.log(`OPS_MEMTENT_ORIGINS ${JSON.stringify(all("SELECT origin, status, count(*) AS n FROM memory_records GROUP BY 1, 2 ORDER BY 1, 2"))}`);
console.log(`OPS_MEMTENT_RECHECKS ${JSON.stringify(all("SELECT b.started_at, b.finished_at, b.status, (SELECT count(*) FROM memory_change_batch_items i WHERE i.batch_id = b.id) AS items FROM memory_change_batches b WHERE b.kind = 'recheck' ORDER BY b.started_at"))}`);
const marks = all("SELECT s.key, s.value_json, t.origin FROM product_state_records s LEFT JOIN threads t ON 'context-external-content:thread:' || t.id = s.key WHERE s.key LIKE 'context-external-content:thread:%' AND t.origin = 'owner'");
if (!Array.isArray(marks)) console.log(`OPS_MEMTENT_MARK ${JSON.stringify(marks)}`);
for (const mark of rowsOf(marks)) {
  const sources = JSON.parse(mark.value_json).sources ?? [];
  console.log(`OPS_MEMTENT_MARK ${JSON.stringify({ thread_origin: mark.origin, sources: sources.map(({ origin, firstSeenAt }) => ({ origin: originName(String(origin)), first: firstSeenAt })).sort((left, right) => String(left.first).localeCompare(String(right.first))) })}`);
}
console.log(`OPS_MEMTENT_DREAMS ${JSON.stringify(all("SELECT substr(id, 1, 14) AS id, status, attempts, error_code, started_at, finished_at, source_through_at, output_ref IS NOT NULL AS has_output FROM memory_change_batches WHERE kind = 'dream' ORDER BY started_at DESC LIMIT 60"))}`);
JS
  ) 2>&1 | cut -c1-16000
  "$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"memory-dream.completed"' | tail -60 | grep -oE '"timestamp":"[^"]{1,40}"|"batchId":"dream:[0-9a-f]{8}|"(created|updated|trashed|confirmed|doubted|skipped_[A-Z0-9_]+)":[0-9]+' | tr -d '"' | awk '/^timestamp:/{if (line != "") print line; line="OPS_MEMTENT_CHECKS"} {line=line " " $0} END{if (line != "") print line}'
}

developer_facts_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_DEVFACTS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const since = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
const print = (name, sql, ...values) => {
  let rows;
  try {
    rows = database.prepare(sql).all(...values);
  } catch (error) {
    console.log(`OPS_DEVFACTS_ERROR ${name} ${error.message}`);
    return;
  }
  for (const row of rows) console.log(`OPS_DEVFACTS_${name} ${JSON.stringify(row)}`);
};
print("EVENT", "SELECT source_kind AS kind, from_owner, thread_id IS NULL OR thread_id IN (SELECT thread_id FROM main_threads) AS own_thread, status, outcome, reason_code AS reason, substr(run_id, 1, 22) AS run, attempts, failures, created_at, updated_at FROM inbox_events WHERE created_at >= ? ORDER BY created_at, id", since);
print("RUN", "SELECT substr(r.id, 1, 22) AS run, t.source_type AS source, r.thread_id IN (SELECT thread_id FROM main_threads) AS in_main, r.status, r.created_at, r.updated_at FROM runs r LEFT JOIN triggers t ON t.id = r.trigger_id WHERE r.created_at >= ? ORDER BY r.created_at, r.id", since);
print("SPOKE", "WITH said AS (SELECT run_id, min(occurred_at) AS said_at FROM tool_call_observations WHERE tool = 'user_notify' AND outcome = 'succeeded' AND occurred_at >= ? GROUP BY run_id) SELECT said_at, substr(run_id, 1, 22) AS run, (SELECT group_concat(kind) FROM (SELECT DISTINCT source_kind AS kind FROM inbox_events e WHERE e.run_id = said.run_id ORDER BY 1)) AS woken_by, (SELECT group_concat(tool) FROM (SELECT tool FROM tool_call_observations t WHERE t.run_id = said.run_id AND t.occurred_at < said.said_at ORDER BY t.occurred_at, t.tool_call_id)) AS before FROM said ORDER BY said_at, run_id", since);
print("REVIEW", "SELECT due_at, set_by, status, fired_at, created_at FROM main_thread_reviews ORDER BY created_at, id");
print("MISSED", "SELECT substr(run_id, 1, 22) AS run, created_at FROM missed_records WHERE created_at >= ? ORDER BY created_at", since);
print("ACTION", "SELECT substr(run_id, 1, 22) AS run, tool, capability_ref AS capability, undo, undo_of IS NOT NULL AS is_undo, state, basis, error_code AS error, created_at, settled_at FROM action_ledger WHERE created_at >= ? ORDER BY created_at, id", since);
print("SPEND", "SELECT substr(reserved_at, 1, 10) AS day, status, reason_code AS reason, actual_cost_micros IS NOT NULL AS confirmed, count(*) AS n, coalesce(sum(actual_cost_micros), 0) AS actual, sum(estimated_cost_micros) AS estimated FROM model_budget_allocations WHERE reserved_at >= ? GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4", since);
JS
  ) 2>&1 | cut -c1-1000
}

action_ledger_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_ACTIONS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const columns = all("SELECT name FROM pragma_table_info('action_ledger') ORDER BY cid");
console.log(`OPS_ACTIONS_COLUMNS ${JSON.stringify(Array.isArray(columns) ? columns.map((row) => row.name) : columns)}`);
const indexes = all("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'action_ledger' ORDER BY name");
console.log(`OPS_ACTIONS_INDEXES ${JSON.stringify(Array.isArray(indexes) ? indexes.map((row) => row.name) : indexes)}`);
console.log(`OPS_ACTIONS_GROUPS ${JSON.stringify(all("SELECT capability_ref, undo, state, basis, error_code, undo_of IS NOT NULL AS is_undo, hold_until IS NOT NULL AS held, count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM action_ledger GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2, 3, 4, 5, 6, 7"))}`);
console.log(`OPS_CARDS_GROUPS ${JSON.stringify(all("SELECT json_extract(a.record_json, '$.intentSnapshot.capabilityRef') AS capability_ref, (SELECT group_concat(json_extract(t.value, '$.type')) FROM json_each(a.record_json, '$.intentSnapshot.targets') t) AS target_types, a.status, json_extract(a.record_json, '$.answerGoesTo') AS answer_goes_to, r.status AS run_status, count(*) AS n, max(a.requested_at) AS last_at, max(a.decided_at) AS last_decided_at FROM approval_requests a LEFT JOIN runs r ON r.id = a.run_id WHERE a.status = 'pending' OR a.decided_at >= ? GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5", new Date(Date.now() - 2 * 86400 * 1000).toISOString()))}`);
JS
  ) 2>&1 | cut -c1-12000
}

budget_ledger_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_BUDGET unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return `ERROR ${error.message}`;
  }
};
const since = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
console.log(`OPS_BUDGET_SINCE ${since}`);
console.log(`OPS_BUDGET_ALLOCATIONS ${JSON.stringify(all("SELECT a.status, a.reason_code, r.status AS run_status, a.model_ref, count(*) AS n, sum(a.estimated_cost_micros) AS estimated_micros, sum(a.actual_cost_micros) AS actual_micros, min(a.reserved_at) AS first_at, max(a.reserved_at) AS last_at FROM model_budget_allocations a LEFT JOIN model_budget_accounts c ON c.owner_id = a.owner_id AND c.agent_id = a.agent_id AND c.account_id = a.account_id LEFT JOIN runs r ON r.id = c.run_id WHERE a.reserved_at >= ? GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4", since))}`);
console.log(`OPS_BUDGET_ACCOUNTS ${JSON.stringify(all("SELECT c.status, r.status AS run_status, count(*) AS n, sum(c.reserved_cost_micros) AS reserved_micros, sum(c.spent_cost_micros) AS spent_micros FROM model_budget_accounts c JOIN runs r ON r.id = c.run_id WHERE r.created_at >= ? GROUP BY 1, 2 ORDER BY 1, 2", since))}`);
const cancelled = all("SELECT id, created_at, updated_at FROM runs WHERE status = 'cancelled' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 10", since);
if (!Array.isArray(cancelled)) {
  console.log(`OPS_BUDGET_CANCELLED ${JSON.stringify(cancelled)}`);
  process.exit(0);
}
for (const run of cancelled) {
  const allocations = all("SELECT a.status, a.reason_code, count(*) AS n, sum(a.estimated_cost_micros) AS estimated_micros, sum(a.actual_cost_micros) AS actual_micros FROM model_budget_allocations a JOIN model_budget_accounts c ON c.owner_id = a.owner_id AND c.agent_id = a.agent_id AND c.account_id = a.account_id WHERE c.run_id = ? GROUP BY 1, 2 ORDER BY 1, 2", run.id);
  const observations = all("SELECT count(*) AS n FROM model_usage_observations WHERE run_id = ?", run.id);
  const account = all("SELECT status, reserved_cost_micros AS reserved_micros, spent_cost_micros AS spent_micros FROM model_budget_accounts WHERE run_id = ?", run.id);
  console.log(`OPS_BUDGET_CANCELLED ${JSON.stringify({ created_at: run.created_at, updated_at: run.updated_at, account, allocations, observations })}`);
}
JS
  ) 2>&1 | cut -c1-12000
}

model_wait_report() {
  local host="${HIMAWARI_OPS_MODEL_HOST:-https://api.anthropic.com}" attempt timing magpie_user magpie_home routing
  timing='dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} first=%{time_starttransfer} code=%{http_code} edge=%{remote_ip}'
  for attempt in 1 2 3 4 5; do
    echo "OPS_MODEL_NETWORK new_connection $attempt $("$curl_bin" -sS -m 20 -o /dev/null -X POST -H 'content-type: application/json' -H 'anthropic-version: 2023-06-01' --data-binary '{}' -w "$timing" "$host/v1/messages" 2>&1 | tr '\n' ' ' | cut -c1-300)"
  done
  "$curl_bin" -sS -m 40 -o /dev/null -X POST -H 'content-type: application/json' -H 'anthropic-version: 2023-06-01' --data-binary '{}' -w "OPS_MODEL_NETWORK same_connection $timing new=%{num_connects}\n" \
    "$host/v1/messages" -o /dev/null "$host/v1/messages" -o /dev/null "$host/v1/messages" -o /dev/null "$host/v1/messages" -o /dev/null "$host/v1/messages" -o /dev/null "$host/v1/messages" 2>&1 | cut -c1-300
  routing="${HIMAWARI_OPS_MAGPIE_ROUTING:-}"
  if [[ -z "$routing" ]]; then
    magpie_user="$("$systemctl_bin" show magpie.service --no-pager -p User 2>/dev/null | sed -n 's/^User=//p' | head -1)"
    magpie_home="$(getent passwd "${magpie_user:-root}" | cut -d: -f6)"
    routing="$magpie_home/.config/magpie/routing"
  fi
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_MODEL_WAIT unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$routing" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const { existsSync, readdirSync, readFileSync } = require("node:fs");
const [file, routing] = process.argv.slice(2);
const word = (value) => (typeof value === "string" && /^[A-Za-z0-9_.:/-]{1,80}$/u.test(value) ? value : null);
const number = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const numbers = (value) =>
  Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {})
      .filter(([key, item]) => /^[A-Za-z]{1,20}$/u.test(key) && (typeof item === "number" || typeof item === "boolean"))
      .map(([key, item]) => [key, typeof item === "boolean" ? item : number(item)]),
  );
const days = existsSync(routing) ? readdirSync(routing).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name)).sort().slice(-9) : [];
console.log(`OPS_MODEL_ROUTING_DAYS ${days.map((name) => name.slice(0, 10)).join(",") || "none"}`);
for (const day of days)
  for (const line of readFileSync(`${routing}/${day}`, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      console.log("OPS_MODEL_ROUTING unreadable");
      continue;
    }
    const last = Array.isArray(entry.tries) ? entry.tries.at(-1) : undefined;
    const time = typeof entry.time === "string" && !Number.isNaN(Date.parse(entry.time)) ? new Date(entry.time).toISOString() : null;
    console.log(
      `OPS_MODEL_ROUTING ${JSON.stringify({ time, model: word(entry.model), effort: word(entry.effort), status: number(entry.status), tries: Array.isArray(entry.tries) ? entry.tries.length : 0, ttft: number(entry.ttft), firstText: number(entry.firstText), ms: number(entry.ms), prompt: number(entry.prompt?.tokens), out: number(entry.out), bytes: number(entry.bytes), net: numbers(last?.net) })}`,
    );
  }
const database = new DatabaseSync(file, { readOnly: true });
const since = new Date(Date.now() - 10 * 86400000).toISOString();
const grouped = new Map();
for (const row of database.prepare("SELECT substr(occurred_at, 1, 10) AS day, tool, duration_ms AS ms FROM tool_call_observations WHERE occurred_at > ? AND duration_ms IS NOT NULL ORDER BY occurred_at").iterate(since)) {
  const key = `${row.day} ${word(row.tool) ?? "other"}`;
  grouped.set(key, [...(grouped.get(key) ?? []), Number(row.ms)]);
}
for (const [key, times] of grouped) {
  times.sort((left, right) => left - right);
  console.log(`OPS_TOOL_TIME ${key} n=${times.length} median=${times[Math.floor((times.length - 1) / 2)]} max=${times.at(-1)}`);
}
JS
  ) 2>&1 | cut -c1-600
}

db_size_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_DB_SIZE unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const one = (sql) => database.prepare(sql).get();
const mb = (bytes) => (Number(bytes ?? 0) / 1048576).toFixed(1);
const pageSize = Number(one("PRAGMA page_size").page_size);
const pageCount = Number(one("PRAGMA page_count").page_count);
const freePages = Number(one("PRAGMA freelist_count").freelist_count);
const autoVacuum = ["none", "full", "incremental"][Number(one("PRAGMA auto_vacuum").auto_vacuum)] ?? "unknown";
const disk = require("node:fs").statfsSync(require("node:path").dirname(process.argv[2]));
console.log(`OPS_DB_SIZE file=${mb(pageSize * pageCount)}MB free=${mb(pageSize * freePages)}MB page=${pageSize} auto_vacuum=${autoVacuum} disk_free=${mb(disk.bavail * disk.bsize)}MB`);
const counted = (sql) => {
  try {
    return Number(Object.values(one(sql))[0] ?? 0);
  } catch {
    return "absent";
  }
};
console.log(`OPS_DB_CONVERSION snapshots=${counted("SELECT count(*) FROM run_payload_artifacts WHERE purpose = 'runtime_history' AND substr(operation_key, 1, 9) = 'snapshot:'")} snapshot_runs_without_record=${counted("SELECT count(DISTINCT a.run_id) FROM run_payload_artifacts a WHERE a.purpose = 'runtime_history' AND substr(a.operation_key, 1, 9) = 'snapshot:' AND NOT EXISTS (SELECT 1 FROM conversation_heads h WHERE h.run_id = a.run_id)")} recorded_runs=${counted("SELECT count(*) FROM conversation_heads")} old_copies=${counted("SELECT count(*) FROM run_payload_artifacts WHERE purpose = 'trace' AND substr(operation_key, 1, 8) = 'runtime:'")}`);
console.log(`OPS_DB_RUN_LOGS expired_runs=${counted("SELECT count(*) FROM run_log_expiries")} trace_rows=${counted("SELECT count(*) FROM trace_events")} oldest_trace=${(() => { try { return one("SELECT min(recorded_at) AS at FROM trace_events").at ?? "none"; } catch { return "absent"; } })()}`);
const tableNames = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
console.log(`OPS_DB_TABLE_ROWS ${tableNames.map((name) => `${name}=${counted(`SELECT count(*) FROM "${name.replaceAll('"', '""')}"`)}`).join(" ")}`);
if (tableNames.includes("perception_records")) {
  const byType = database.prepare("SELECT type, count(*) AS n FROM perception_records GROUP BY type ORDER BY type").all();
  console.log(`OPS_DB_PERCEPTION_TYPES ${byType.map((row) => `${row.type}=${row.n}`).join(" ") || "none"}`);
}
for (const row of database.prepare("SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 25").all()) {
  console.log(`OPS_DB_OBJECT ${row.name} ${mb(row.bytes)}MB`);
}
const linked = database.prepare(`SELECT coalesce(a.purpose, 'unlinked') AS purpose, count(*) AS n, sum(length(p.ciphertext)) AS bytes
  FROM payloads p LEFT JOIN run_payload_artifacts a ON a.owner_id = p.owner_id AND a.agent_id = p.agent_id AND a.payload_ref = p.ref
  GROUP BY 1 ORDER BY bytes DESC`).all();
for (const row of linked) console.log(`OPS_DB_PAYLOAD_PURPOSE ${row.purpose} rows=${row.n} ${mb(row.bytes)}MB`);
const days = database.prepare(`SELECT substr(p.created_at, 1, 10) AS day, coalesce(a.purpose, 'unlinked') AS purpose, count(*) AS n, sum(length(p.ciphertext)) AS bytes
  FROM payloads p LEFT JOIN run_payload_artifacts a ON a.owner_id = p.owner_id AND a.agent_id = p.agent_id AND a.payload_ref = p.ref
  WHERE p.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-21 days')
  GROUP BY 1, 2 ORDER BY 1, 2`).all();
for (const row of days) console.log(`OPS_DB_PAYLOAD_DAY ${row.day} ${row.purpose} rows=${row.n} ${mb(row.bytes)}MB`);
const runs = database.prepare(`SELECT substr(created_at, 1, 10) AS day, count(*) AS n FROM runs
  WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-21 days') GROUP BY 1 ORDER BY 1`).all();
console.log(`OPS_DB_RUNS_DAY ${runs.map((row) => `${row.day}=${row.n}`).join(" ")}`);
const recent = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')";
for (const [window, filter] of [["all", "1"], ["7d", `t.recorded_at >= ${recent}`]]) {
  const types = database.prepare(`SELECT t.event_type AS kind, count(*) AS n, sum(length(p.ciphertext)) AS bytes, max(length(p.ciphertext)) AS largest
    FROM trace_events t JOIN payloads p ON p.ref = t.payload_ref WHERE ${filter} GROUP BY 1 ORDER BY bytes DESC LIMIT 30`).all();
  for (const row of types) console.log(`OPS_DB_TRACE_TYPE ${window} ${row.kind} rows=${row.n} ${mb(row.bytes)}MB largest=${(Number(row.largest ?? 0) / 1024).toFixed(0)}KB`);
}
const artifactKind = (key) => {
  const parts = String(key ?? "").split(":");
  const kind = parts.slice(2).findLast((part) => /^[a-z_]+$/.test(part));
  if (parts[0] === "runtime" && kind) return `runtime:${kind}`;
  return /^[a-z0-9_-]+$/.test(parts[0]) ? parts[0] : "other";
};
for (const [window, filter] of [["all", "1"], ["7d", `p.created_at >= ${recent}`]]) {
  const groups = new Map();
  for (const row of database.prepare(`SELECT a.purpose AS purpose, a.operation_key AS key, length(p.ciphertext) AS bytes
    FROM run_payload_artifacts a JOIN payloads p ON p.owner_id = a.owner_id AND p.agent_id = a.agent_id AND p.ref = a.payload_ref
    WHERE ${filter}`).iterate()) {
    const name = `${row.purpose} ${artifactKind(row.key)}`;
    const group = groups.get(name) ?? { n: 0, bytes: 0, largest: 0 };
    const bytes = Number(row.bytes ?? 0);
    group.n += 1;
    group.bytes += bytes;
    group.largest = Math.max(group.largest, bytes);
    groups.set(name, group);
  }
  for (const [name, row] of [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 40)) {
    console.log(`OPS_DB_ARTIFACT_KIND ${window} ${name} rows=${row.n} ${mb(row.bytes)}MB largest=${(row.largest / 1024).toFixed(0)}KB`);
  }
}
for (const [window, filter] of [["all", "1"], ["7d", `p.created_at >= ${recent}`]]) {
  const history = one(`SELECT count(*) AS n, count(DISTINCT a.operation_key) AS distinct_n, sum(length(p.ciphertext)) AS bytes, max(length(p.ciphertext)) AS largest
    FROM run_payload_artifacts a JOIN payloads p ON p.owner_id = a.owner_id AND p.agent_id = a.agent_id AND p.ref = a.payload_ref
    WHERE a.purpose = 'runtime_history' AND a.operation_key LIKE 'message:%' AND ${filter}`);
  const unique = one(`SELECT sum(bytes) AS bytes FROM (SELECT max(length(p.ciphertext)) AS bytes
    FROM run_payload_artifacts a JOIN payloads p ON p.owner_id = a.owner_id AND p.agent_id = a.agent_id AND p.ref = a.payload_ref
    WHERE a.purpose = 'runtime_history' AND a.operation_key LIKE 'message:%' AND ${filter} GROUP BY a.operation_key)`);
  console.log(`OPS_DB_CONVERSATION ${window} rows=${history.n} distinct=${history.distinct_n} stored=${mb(history.bytes)}MB unique=${mb(unique.bytes)}MB largest=${(Number(history.largest ?? 0) / 1024).toFixed(0)}KB`);
}
const shared = one(`SELECT count(*) AS n FROM trace_events t JOIN run_payload_artifacts a ON a.payload_ref = t.payload_ref`);
console.log(`OPS_DB_TRACE_ALSO_ARTIFACT rows=${shared.n}`);
const rows = (sql) => {
  try {
    return database.prepare(sql).all();
  } catch {
    return "absent";
  }
};
const listed = (value) => (value === "absent" ? "absent" : JSON.stringify(value));
console.log(`OPS_WEB_PUSH_OUTBOX ${listed(rows(`SELECT coalesce(channel, 'unrouted') AS channel, kind, count(*) AS n, sum(created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) AS last_30d, max(created_at) AS last_created FROM web_push_outbox GROUP BY 1, 2 ORDER BY 1, 2`))}`);
console.log(`OPS_WEB_PUSH_ATTEMPTS ${listed(rows(`SELECT coalesce(channel, 'web_push') AS channel, status, count(*) AS n, sum(updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) AS last_30d, max(updated_at) AS last_updated FROM web_push_attempts GROUP BY 1, 2 ORDER BY 1, 2`))}`);
console.log(`OPS_APNS_REGISTRATIONS ${listed(rows(`SELECT r.push_type AS push_type, r.status AS status, coalesce(d.status, 'no_device') AS device, d.companion_of IS NULL AS primary_device, count(*) AS n FROM apns_registrations r LEFT JOIN paired_devices d ON d.id = r.device_id GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`))}`);
JS
  ) || echo "OPS_DB_SIZE failed"
}

developer_numbers_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_DEVELOPER unavailable node=$node_bin database=$database"
    return
  fi
  local deploy_base="${HIMAWARI_OPS_DEPLOY_BASE:-}"
  [[ -n "$deploy_base" || -z "$lock_file" ]] || deploy_base="$(dirname "$lock_file")"
  [[ -n "$deploy_base" ]] || deploy_base=/var/lib/himawari-deploy
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$deploy_base" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const all = (sql, ...values) => {
  try {
    return database.prepare(sql).all(...values);
  } catch (error) {
    return [];
  }
};
const now = Date.now();
const since = new Date(now - 30 * 86400 * 1000).toISOString();
const releases = all("SELECT release, min(started_at) AS started_at FROM service_release_starts WHERE started_at >= ? GROUP BY release ORDER BY started_at", since);
const releaseOf = (at) => {
  let found = null;
  for (const row of releases) if (row.started_at <= at) found = row.release;
  return found;
};
const runs = all(
  "SELECT r.id, r.status, r.created_at, r.updated_at, f.first_text_at, (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id) AS tools, (SELECT count(*) FROM tool_call_observations t WHERE t.run_id = r.id AND t.outcome = 'failed') AS tool_failures, (SELECT count(*) FROM owner_run_stops s WHERE s.run_id = r.id) AS stopped, (SELECT count(*) FROM approval_requests a WHERE a.run_id = r.id AND a.status = 'denied') AS denied FROM runs r LEFT JOIN run_first_text_observations f ON f.run_id = r.id WHERE r.created_at >= ? ORDER BY r.created_at",
  since,
);
const quantile = (values, q) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const finished = new Set(["completed", "failed", "cancelled"]);
const byRelease = new Map();
for (const run of runs) {
  const release = releaseOf(run.created_at) ?? "before";
  const row = byRelease.get(release) ?? { finished: 0, completed: 0, failed: 0, stopped: 0, firstText: [], durations: [], tools: [] };
  if (finished.has(run.status)) {
    row.finished += 1;
    if (run.status === "completed") {
      row.completed += 1;
      row.durations.push(Date.parse(run.updated_at) - Date.parse(run.created_at));
    }
    if (run.status === "failed") row.failed += 1;
    if (run.stopped) row.stopped += 1;
    row.tools.push(run.tools);
  }
  if (run.first_text_at) row.firstText.push(Date.parse(run.first_text_at) - Date.parse(run.created_at));
  byRelease.set(release, row);
}
const usage = all("SELECT u.run_id, u.purpose, u.model, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_reported, u.occurred_at, s.miss_cause, s.missed_tokens, s.compared_invocation_id IS NOT NULL AS compared FROM model_usage_observations u LEFT JOIN model_request_shapes s ON s.run_id = u.run_id AND s.invocation_id = u.invocation_id WHERE u.occurred_at >= ?", since);
const cache = new Map();
const purposeTokens = new Map();
for (const call of usage) {
  const release = releaseOf(call.occurred_at) ?? "before";
  if (call.purpose === "chat" && call.cache_reported) {
    const row = cache.get(release) ?? { calls: 0, input: 0, read: 0 };
    row.calls += 1;
    row.input += call.input_tokens;
    row.read += call.cache_read_tokens;
    cache.set(release, row);
  }
  const day = call.occurred_at.slice(0, 10);
  const key = `${day}|${call.purpose}`;
  purposeTokens.set(key, (purposeTokens.get(key) ?? 0) + call.input_tokens);
}
for (const row of releases) {
  const tasks = byRelease.get(row.release) ?? { finished: 0, completed: 0, failed: 0, stopped: 0, firstText: [], durations: [], tools: [] };
  const hits = cache.get(row.release) ?? { calls: 0, input: 0, read: 0 };
  console.log(`OPS_DEVELOPER_RELEASE ${JSON.stringify({ release: row.release, started_at: row.started_at, finished: tasks.finished, completed: tasks.completed, failed: tasks.failed, stopped: tasks.stopped, first_text_p50_ms: quantile(tasks.firstText, 0.5), first_text_n: tasks.firstText.length, duration_p95_ms: quantile(tasks.durations, 0.95), duration_n: tasks.durations.length, tools_p95: quantile(tasks.tools, 0.95), cache_calls: hits.calls, cache_rate: hits.input ? hits.read / hits.input : null })}`);
}
const byDay = new Map();
const dayRow = (day) => byDay.get(day) ?? { finished: 0, completed: 0, failed: 0, stopped: 0, firstText: [], durations: [], input: 0, read: 0, calls: 0 };
for (const run of runs) {
  const day = run.created_at.slice(0, 10);
  const row = dayRow(day);
  if (finished.has(run.status)) {
    row.finished += 1;
    if (run.status === "completed") {
      row.completed += 1;
      row.durations.push(Date.parse(run.updated_at) - Date.parse(run.created_at));
    }
    if (run.status === "failed") row.failed += 1;
    if (run.stopped) row.stopped += 1;
  }
  if (run.first_text_at) row.firstText.push(Date.parse(run.first_text_at) - Date.parse(run.created_at));
  byDay.set(day, row);
}
for (const call of usage) {
  if (call.purpose !== "chat" || !call.cache_reported) continue;
  const day = call.occurred_at.slice(0, 10);
  const row = dayRow(day);
  row.calls += 1;
  row.input += call.input_tokens;
  row.read += call.cache_read_tokens;
  byDay.set(day, row);
}
for (const [day, row] of [...byDay].sort(([left], [right]) => left.localeCompare(right)))
  console.log(`OPS_DEVELOPER_DAY ${JSON.stringify({ day, finished: row.finished, completed: row.completed, failed: row.failed, stopped: row.stopped, first_text_p50_ms: quantile(row.firstText, 0.5), first_text_n: row.firstText.length, duration_p95_ms: quantile(row.durations, 0.95), duration_n: row.durations.length, cache_calls: row.calls, cache_rate: row.input ? row.read / row.input : null })}`);
const slow = new Map([...byRelease].map(([release, row]) => [release, quantile(row.durations, 0.95)]));
for (const run of runs) {
  const release = releaseOf(run.created_at) ?? "before";
  const duration = Date.parse(run.updated_at) - Date.parse(run.created_at);
  const reasons = [];
  if (run.status === "failed") reasons.push("failed");
  if (run.stopped) reasons.push("stopped");
  if (run.denied) reasons.push("denied");
  if (run.tools > 30) reasons.push("loop");
  if (run.tool_failures) reasons.push("tool_failed");
  if (run.status === "completed" && slow.get(release) !== null && (byRelease.get(release)?.durations.length ?? 0) >= 20 && duration > slow.get(release)) reasons.push("slow");
  if (!finished.has(run.status) && now - Date.parse(run.updated_at) > 10 * 60 * 1000) reasons.push("stuck");
  if (!reasons.length) continue;
  console.log(`OPS_DEVELOPER_RUN ${JSON.stringify({ id: run.id.slice(0, 18), release, status: run.status, created_at: run.created_at, duration_ms: duration, tools: run.tools, reasons })}`);
  for (const step of all("SELECT tool, outcome, duration_ms AS d, occurred_at AS t FROM tool_call_observations WHERE run_id = ? ORDER BY occurred_at", run.id))
    console.log(`OPS_DEVELOPER_STEP ${JSON.stringify({ run: run.id.slice(0, 18), kind: "tool", ...step })}`);
  for (const step of all("SELECT u.occurred_at AS t, u.purpose, u.model, u.input_tokens AS i, u.output_tokens AS o, u.cache_read_tokens AS c, (SELECT coalesce(b.actual_cost_micros, b.estimated_cost_micros) FROM model_budget_allocations b WHERE b.operation_key = 'model-invocation:' || u.invocation_id) AS u FROM model_usage_observations u WHERE u.run_id = ? ORDER BY u.occurred_at", run.id))
    console.log(`OPS_DEVELOPER_STEP ${JSON.stringify({ run: run.id.slice(0, 18), kind: "model", ...step })}`);
}
for (const run of runs)
  console.log(`OPS_DEVELOPER_RUNROW ${JSON.stringify({ id: run.id.slice(0, 18), t: run.created_at, e: run.updated_at, s: run.status, f: run.first_text_at ? Date.parse(run.first_text_at) - Date.parse(run.created_at) : null, k: run.tools, x: run.tool_failures, p: run.stopped ? 1 : 0, n: run.denied })}`);
for (const call of usage)
  console.log(`OPS_DEVELOPER_CALL ${JSON.stringify({ t: call.occurred_at, run: call.run_id.slice(0, 18), p: call.purpose, m: call.model, i: call.input_tokens, c: call.cache_read_tokens, o: call.output_tokens, r: call.cache_reported ? 1 : 0, w: call.miss_cause ?? null, x: call.missed_tokens ?? null, v: call.compared ? 1 : 0 })}`);
const partLabel = (value) => (/^[\p{L}\p{N} ._:-]{1,60}$/u.test(String(value)) ? String(value) : "other");
const partsOf = (text) => {
  try {
    const rows = JSON.parse(text);
    return Array.isArray(rows) ? rows.filter((row) => Array.isArray(row) && row.length >= 5) : [];
  } catch {
    return [];
  }
};
const partFacts = (row) => (row ? [partLabel(row[0]), partLabel(row[1]), partLabel(row[2]), Number(row[3]) || 0] : null);
const grouped = (rows) => {
  const sums = new Map();
  for (const row of rows) {
    const key = `${partLabel(row[0])} ${partLabel(row[1])} ${partLabel(row[2])}`;
    const entry = sums.get(key) ?? [0, 0];
    entry[0] += 1;
    entry[1] += Number(row[3]) || 0;
    sums.set(key, entry);
  }
  return Object.fromEntries([...sums].sort((left, right) => right[1][1] - left[1][1]).slice(0, 8));
};
const partCalls = all(
  "SELECT u.run_id, u.purpose, u.input_tokens, u.cache_read_tokens, u.occurred_at, r.thread_id, q.parts, s.miss_cause FROM model_usage_observations u JOIN runs r ON r.id = u.run_id JOIN model_request_parts q ON q.run_id = u.run_id AND q.invocation_id = u.invocation_id LEFT JOIN model_request_shapes s ON s.run_id = u.run_id AND s.invocation_id = u.invocation_id WHERE u.occurred_at >= ? AND u.purpose IN ('chat', 'other') AND q.parts IS NOT NULL ORDER BY u.occurred_at",
  new Date(now - 7 * 86400 * 1000).toISOString(),
);
const lastInThread = new Map();
const rewriteTotals = new Map();
for (const call of partCalls) {
  const parts = partsOf(call.parts);
  const previous = lastInThread.get(call.thread_id);
  lastInThread.set(call.thread_id, { parts, occurred_at: call.occurred_at });
  if (!previous) continue;
  let at = 0;
  while (at < previous.parts.length && at < parts.length && previous.parts[at][4] === parts[at][4]) at += 1;
  const total = rewriteTotals.get(call.purpose) ?? { compared: 0, appended: 0, rewritten: 0 };
  total.compared += 1;
  if (at >= previous.parts.length) {
    total.appended += 1;
    rewriteTotals.set(call.purpose, total);
    continue;
  }
  total.rewritten += 1;
  rewriteTotals.set(call.purpose, total);
  const weight = (rows) => rows.reduce((sum, row) => sum + (Number(row[3]) || 0), 0);
  const sentNow = new Set(parts.map((row) => row[4]));
  const sentBefore = new Set(previous.parts.map((row) => row[4]));
  const tail = previous.parts.slice(at);
  console.log(`OPS_DEVELOPER_REWRITE ${JSON.stringify({ t: call.occurred_at, run: call.run_id.slice(0, 18), p: call.purpose, i: call.input_tokens, c: call.cache_read_tokens, w: call.miss_cause ?? null, gap_s: Math.round((Date.parse(call.occurred_at) - Date.parse(previous.occurred_at)) / 1000), before_n: previous.parts.length, now_n: parts.length, at, kept: weight(parts.slice(0, at)), resent: weight(tail.filter((row) => sentNow.has(row[4]))), was: partFacts(previous.parts[at]), now: partFacts(parts[at]), gone: grouped(tail.filter((row) => !sentNow.has(row[4]))), added: grouped(parts.slice(at).filter((row) => !sentBefore.has(row[4]))) })}`);
}
console.log(`OPS_DEVELOPER_REWRITES ${JSON.stringify(Object.fromEntries(rewriteTotals))}`);
for (const row of all("SELECT u.purpose, u.model, count(*) AS calls, sum(u.input_tokens) AS input, sum(u.cache_read_tokens) AS read, sum(u.cache_write_tokens) AS written, max(i.pricing_input) AS price_input, max(i.pricing_cache_read) AS price_read, max(i.pricing_cache_write) AS price_write FROM model_usage_observations u LEFT JOIN model_invocation_identities i ON i.run_id = u.run_id AND i.invocation_id = u.invocation_id WHERE u.occurred_at >= ? AND u.purpose IN ('chat', 'other') GROUP BY 1, 2 ORDER BY 1, 2", new Date(now - 7 * 86400 * 1000).toISOString()))
  console.log(`OPS_DEVELOPER_CACHE_WRITE ${JSON.stringify(row)}`);
for (const cost of all("SELECT reserved_at AS t, model_ref AS m, coalesce(actual_cost_micros, estimated_cost_micros) AS u FROM model_budget_allocations WHERE reserved_at >= ? ORDER BY reserved_at", since))
  console.log(`OPS_DEVELOPER_COST ${JSON.stringify(cost)}`);
for (const row of releases) {
  let commit = null;
  let subject = null;
  let pr = null;
  try {
    const recorded = readFileSync(`${process.argv[3]}/production/release-commits/${row.release}`, "utf8").slice(0, 40);
    if (/^[0-9a-f]{40}$/u.test(recorded)) commit = recorded;
  } catch {}
  if (commit) {
    try {
      const [first, ...rest] = execFileSync("git", ["-C", `${process.argv[3]}/ops-mirror.git`, "log", "-1", "--format=%s%n%b", commit], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").map((line) => line.trim());
      const merged = /^Merge pull request \x23(\d+) /u.exec(first);
      const squashed = /\(\x23(\d+)\)$/u.exec(first);
      pr = merged ? Number(merged[1]) : squashed ? Number(squashed[1]) : null;
      subject = ((merged ? rest.find((line) => line) : first) ?? first).replace(/ \(\x23\d+\)$/u, "").slice(0, 200) || null;
    } catch {}
  }
  console.log(`OPS_DEVELOPER_RELEASE_COMMIT ${JSON.stringify({ release: row.release, commit, pr, subject })}`);
}
console.log(`OPS_DEVELOPER_SPEND ${JSON.stringify(all("SELECT substr(reserved_at, 1, 10) AS day, model_ref, sum(coalesce(actual_cost_micros, estimated_cost_micros)) AS micros, count(*) AS n FROM model_budget_allocations WHERE reserved_at >= ? GROUP BY 1, 2 ORDER BY 1, 2", since))}`);
console.log(`OPS_DEVELOPER_PURPOSE_TOKENS ${JSON.stringify(Object.fromEntries(purposeTokens))}`);
console.log(`OPS_DEVELOPER_MEMORY_UNDO ${JSON.stringify(all("SELECT kind, count(*) AS batches, sum(undone_at IS NOT NULL) AS undone FROM memory_change_batches WHERE started_at >= ? GROUP BY kind", since))}`);
for (const call of all("SELECT run_id, tool, outcome, duration_ms AS d, occurred_at AS t FROM tool_call_observations WHERE outcome <> 'succeeded' AND occurred_at >= ? ORDER BY occurred_at", since))
  console.log(`OPS_DEVELOPER_TOOL_NOT_SUCCEEDED ${JSON.stringify({ run: call.run_id.slice(0, 18), tool: call.tool, outcome: call.outcome, d: call.d, t: call.t })}`);
console.log(`OPS_DEVELOPER_ENDINGS ${JSON.stringify(all("SELECT ending, first_gap AS gap, unchecked_reason AS unchecked, count(*) AS runs, sum(went_on) AS went_on, sum(would_go_on) AS would FROM run_ending_observations WHERE recorded_at >= ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3", since))}`);
for (const row of all("SELECT run_id, ending, confidence, steps_succeeded AS ok, steps_failed AS bad, waiting, went_on, would_go_on AS would, first_gap AS gap, unchecked_reason AS unchecked, recorded_at AS t FROM run_ending_observations WHERE recorded_at >= ? AND ending <> 'chat' ORDER BY recorded_at", since))
  console.log(`OPS_DEVELOPER_ENDING ${JSON.stringify({ run: row.run_id.slice(0, 18), ending: row.ending, confidence: row.confidence, ok: row.ok, bad: row.bad, waiting: row.waiting, went_on: row.went_on, would: row.would, gap: row.gap, unchecked: row.unchecked, t: row.t })}`);
console.log(`OPS_DEVELOPER_OWNERS ${JSON.stringify(all("SELECT count(DISTINCT owner_id) AS owners FROM runs WHERE created_at >= ?", since))}`);
JS
  ) 2>&1 | cut -c1-4000
}

phone_errands_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_PHONE_ERRANDS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const known = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'product_state_records'").get();
const row = known && database.prepare("SELECT value_json FROM product_state_records WHERE key = 'phone-errands:numbers'").get();
const errands = row ? JSON.parse(row.value_json).errands : [];
const enough = { taps: 50, hits: 48, slowest_tap_ms: 4000 };
const recent = [];
let taps = 0;
for (const errand of errands.toReversed()) {
  if (taps >= enough.taps) break;
  recent.push(errand);
  taps += errand.taps;
}
const hits = recent.reduce((sum, errand) => sum + errand.hits, 0);
const slowest = Math.max(0, ...recent.map((errand) => errand.slowestTapMs));
const proven = taps >= enough.taps && hits / taps >= enough.hits / enough.taps && slowest <= enough.slowest_tap_ms;
console.log(`OPS_PHONE_ERRANDS ${JSON.stringify({ kept: errands.length, recent: recent.length, taps, hits, slowest_tap_ms: slowest, proven_on_the_phone: proven })}`);
for (const { at, end, appVersion, boardVersion, looks, taps, hits, unheard, slowestTapMs, slowestLookMs, longestPictureGapMs, refusals, why = null, fault = null, start = null, card = null, times = null, modelMs = null, sharing = null, shortcuts = null, screen = null } of errands.slice(-20))
  console.log(`OPS_PHONE_ERRAND ${JSON.stringify({ at, end, app: appVersion, board: boardVersion, looks, taps, hits, unheard, slowest_tap_ms: slowestTapMs, slowest_look_ms: slowestLookMs, longest_gap_ms: longestPictureGapMs, refusals, why, fault, start, card, times, model_ms: modelMs, sharing, shortcuts, screen })}`);
JS
  ) || echo "OPS_PHONE_ERRANDS failed"
}

app_health_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_APP_HEALTH unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" "$app_symbols_dir" 3< <("$journalctl_bin" -u "$unit" --since "30 days ago" --no-pager -q -o cat 2>/dev/null | grep -F '"event":"device.stream_opened"' | grep -F '"lastDrop"') <<'JS'
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const { gunzipSync } = require("node:zlib");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const since = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
const all = (sql) => {
  try {
    return database.prepare(sql).all(since);
  } catch {
    return [];
  }
};
const quantile = (values, q) => {
  const sorted = values.filter((value) => value !== null).sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
};
const grouped = (rows, keyOf) => {
  const groups = new Map();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
};
const reports = all("SELECT kind, occurred_at, duration_ms, platform, app_build, call_stack FROM app_reports WHERE occurred_at >= ? ORDER BY occurred_at");
for (const rows of grouped(reports, (row) => `${row.platform}|${row.app_build}|${row.kind}`).values()) {
  const durations = rows.map((row) => row.duration_ms);
  console.log(`OPS_APP_REPORTS ${JSON.stringify({ platform: rows[0].platform, build: rows[0].app_build, kind: rows[0].kind, n: rows.length, p50_ms: quantile(durations, 0.5), p95_ms: quantile(durations, 0.95), first: rows[0].occurred_at, last: rows.at(-1).occurred_at })}`);
}
const platforms = new Map(all("SELECT id, kind FROM paired_devices WHERE ? IS NOT NULL").map((row) => [row.id, { iphone: "ios", mac: "macos", watch: "watchos" }[row.kind]]));
const reconnects = readFileSync(3, "utf8").split("\n").flatMap((line) => {
  try {
    const { timestamp, deviceId, path, lastDrop, lastConnected, lastStatus, lastError, offline, attempts } = JSON.parse(line);
    return [{ at: Date.parse(timestamp), platform: platforms.get(deviceId) ?? "unknown", why: { path, drop: lastDrop, connected_s: lastConnected, status: lastStatus, error: lastError, offline_s: offline, attempts } }];
  } catch {
    return [];
  }
});
const matchMs = 5000;
const reconnectedBy = (row) => {
  const back = Date.parse(row.occurred_at) + (row.duration_ms ?? 0);
  const near = reconnects.filter(({ at, platform }) => platform === row.platform && Math.abs(at - back) <= matchMs);
  return near.sort((left, right) => Math.abs(left.at - back) - Math.abs(right.at - back))[0]?.why ?? null;
};
const crashes = reports.filter(({ kind }) => kind === "crash").map((row) => Date.parse(row.occurred_at));
const secondsAfterCrash = (row) => {
  const before = crashes.filter((at) => at <= Date.parse(row.occurred_at));
  return before.length ? Math.round((Date.parse(row.occurred_at) - Math.max(...before)) / 1000) : null;
};
for (const row of reports.filter(({ kind }) => kind === "server_unreachable"))
  console.log(`OPS_APP_OFFLINE ${JSON.stringify({ at: row.occurred_at, platform: row.platform, build: row.app_build, ms: row.duration_ms, after_crash_s: secondsAfterCrash(row), back: reconnectedBy(row) })}`);
console.log(`OPS_APP_RECONNECTS ${JSON.stringify(Object.fromEntries([...grouped(reconnects, ({ platform, why }) => `${platform}|${why.drop}|${why.status ?? "-"}|${why.error ?? "-"}`)].map(([key, rows]) => [key, rows.length])))}`);
const scrollRows = all("SELECT source, screen, period_start, period_end, scroll_ms, hitch_ms, hitch_ratio_ms_per_s AS ratio, platform, app_build FROM app_scroll_hitches WHERE period_end >= ? ORDER BY period_end");
const isLateFrame = (row) => row.source === "app" && String(row.screen).includes(":late:");
const scrolls = scrollRows.filter((row) => !isLateFrame(row));
for (const row of scrollRows.filter(isLateFrame).slice(-400)) {
  const [screen, work] = row.screen.split(":late:");
  console.log(`OPS_APP_SCROLL_LATE ${JSON.stringify({ build: row.app_build, screen, work, end: row.period_end, frame_ms: row.scroll_ms, late_ms: row.hitch_ms })}`);
}
for (const rows of grouped(scrolls, (row) => `${row.platform}|${row.app_build}|${row.source}|${row.screen}`).values()) {
  const ratios = rows.map((row) => row.ratio);
  console.log(`OPS_APP_SCROLL ${JSON.stringify({ platform: rows[0].platform, build: rows[0].app_build, source: rows[0].source, screen: rows[0].screen, n: rows.length, scroll_ms: rows.reduce((sum, row) => sum + (row.scroll_ms ?? 0), 0), hitch_ms: rows.reduce((sum, row) => sum + (row.hitch_ms ?? 0), 0), ratio_p50: quantile(ratios, 0.5), ratio_max: quantile(ratios, 1), last: rows.at(-1).period_end })}`);
}
const worstScrolls = scrolls.filter((row) => row.source === "app" && row.hitch_ms > 0).sort((left, right) => right.hitch_ms - left.hitch_ms).slice(0, 40);
for (const row of worstScrolls)
  console.log(`OPS_APP_SCROLL_WORST ${JSON.stringify({ build: row.app_build, screen: row.screen, start: row.period_start, end: row.period_end, scroll_ms: row.scroll_ms, hitch_ms: row.hitch_ms, ratio: row.ratio })}`);
const newestBuilds = [...new Set(scrolls.filter((row) => row.source === "app" && row.platform === "ios").map((row) => row.app_build))].sort((left, right) => right.localeCompare(left, "en", { numeric: true })).slice(0, 2);
for (const row of scrolls.filter((row) => row.source === "app" && row.platform === "ios" && newestBuilds.includes(row.app_build)).slice(-400))
  console.log(`OPS_APP_SCROLL_EACH ${JSON.stringify({ build: row.app_build, screen: row.screen, start: row.period_start, end: row.period_end, scroll_ms: row.scroll_ms, hitch_ms: row.hitch_ms })}`);
for (const day of scrolls.filter((row) => row.source === "metrickit")) {
  const own = scrolls.filter((row) => row.source === "app" && row.platform === day.platform && row.period_end > day.period_start && row.period_end <= day.period_end);
  const scrollMs = own.reduce((sum, row) => sum + (row.scroll_ms ?? 0), 0);
  const hitchMs = own.reduce((sum, row) => sum + (row.hitch_ms ?? 0), 0);
  console.log(`OPS_APP_SCROLL_SAME_DAY ${JSON.stringify({ platform: day.platform, start: day.period_start, end: day.period_end, apple: day.ratio, apple_build: day.app_build, own: scrollMs > 0 ? Math.round((hitchMs * 10000) / scrollMs) / 10 : null, own_scroll_ms: scrollMs, own_builds: [...new Set(own.map((row) => row.app_build))] })}`);
}
const tables = new Map();
const words = (encoded) => {
  const bytes = Buffer.from(encoded, "base64");
  return Array.from({ length: bytes.length / 4 }, (_, index) => bytes.readUInt32LE(index * 4));
};
const summed = (values) => {
  let total = 0;
  return values.map((value) => (total += value));
};
const tableOf = (uuid) => {
  if (!/^[0-9A-F-]{36}$/u.test(uuid)) return null;
  if (!tables.has(uuid)) {
    try {
      const table = JSON.parse(gunzipSync(readFileSync(`${process.argv[3]}/${uuid}.json.gz`)).toString("utf8"));
      tables.set(uuid, { names: table.names, starts: summed(words(table.functions.start)), named: words(table.functions.name) });
    } catch {
      tables.set(uuid, null);
    }
  }
  return tables.get(uuid);
};
const nameOf = (frame, top) => {
  const binary = String(frame.binaryName ?? "?").slice(0, 60);
  const offset = frame.offsetIntoBinaryTextSegment;
  const table = tableOf(String(frame.binaryUUID ?? "").toUpperCase());
  if (!table || !Number.isSafeInteger(offset)) return binary;
  const address = top || offset === 0 ? offset : offset - 1;
  const at = table.starts.findLastIndex((start) => start <= address);
  return at < 0 ? binary : String(table.names[table.named[at]]).slice(0, 160);
};
const heaviest = (frames) => (Array.isArray(frames) ? frames : []).reduce((best, frame) => (best === null || (frame?.sampleCount ?? 0) > (best.sampleCount ?? 0) ? frame : best), null);
const mainThread = (text) => {
  try {
    const parsed = JSON.parse(text);
    const stacks = (parsed.callStackTree ?? parsed).callStacks ?? [];
    let frame = heaviest((stacks.find((stack) => stack.threadAttributed === true) ?? stacks[0])?.callStackRootFrames);
    const names = [];
    for (let depth = 0; frame && depth < 512; depth += 1) {
      const name = nameOf(frame, depth === 0);
      if (names.at(-1) !== name) names.push(name);
      frame = heaviest(frame.subFrames);
    }
    return names;
  } catch {
    return [];
  }
};
const crashFrames = (row) => (row.call_stack === null ? ["no stack kept"] : mainThread(row.call_stack));
for (const rows of grouped(reports.filter(({ kind }) => kind === "crash"), (row) => `${row.platform}|${row.app_build}|${crashFrames(row).join(">")}`).values())
  console.log(`OPS_APP_CRASHES ${JSON.stringify({ platform: rows[0].platform, build: rows[0].app_build, n: rows.length, frames: crashFrames(rows[0]).slice(0, 12), at: rows.map((row) => row.occurred_at) })}`);
for (const row of reports.filter((report) => report.call_stack !== null).slice(-20))
  console.log(`OPS_APP_STUCK ${JSON.stringify({ at: row.occurred_at, kind: row.kind, build: row.app_build, ms: row.duration_ms, frames: mainThread(row.call_stack).slice(0, 24) })}`);
const newPhotos = all("SELECT type, occurred_at_ms, received_at_ms FROM perception_records WHERE type IN ('photo.asset', 'photo.screenshot') AND received_at_ms >= unixepoch(?) * 1000 ORDER BY occurred_at_ms");
for (const rows of grouped(newPhotos, ({ type }) => type).values())
  console.log(`OPS_APP_NEW_PHOTOS ${JSON.stringify({ type: rows[0].type, n: rows.length, recent: rows.slice(-30).map((row) => ({ at: new Date(row.occurred_at_ms).toISOString(), after_s: Math.round((row.received_at_ms - row.occurred_at_ms) / 1000) })) })}`);
for (const row of all("SELECT disabled_senses, updated_at FROM perception_settings WHERE ? IS NOT NULL"))
  console.log(`OPS_APP_SENSES_OFF ${JSON.stringify(row)}`);
console.log(`OPS_APP_HEALTH reports=${reports.length} scrolls=${scrolls.length} symbol_tables=${[...tables.values()].filter(Boolean).length}/${tables.size}`);
JS
  ) 2>&1 | cut -c1-4000
}

if [[ "$action" == run-steps ]]; then
  run_steps_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == budget-ledger ]]; then
  budget_ledger_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == task-tree ]]; then
  task_tree_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == rule-book ]]; then
  rule_book_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == memory-tentative ]]; then
  memory_tentative_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == developer-facts ]]; then
  developer_facts_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == developer-pages ]]; then
  serving="$(serving_release)"
  [[ -n "$serving" && -d "$serving" ]] || refuse DEVELOPER_PAGES_RELEASE_UNKNOWN "$unit_path names no release under $install_root/releases" 70
  modules="$(find "$serving/" -maxdepth 6 -type d -path '*/node_modules/@himawari-agent' 2> /dev/null | head -1)"
  [[ -n "$modules" ]] || refuse DEVELOPER_PAGES_RELEASE_INCOMPLETE "the serving release ${serving##*/} has no node_modules/@himawari-agent" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" show main:scripts/operations/developer-pages.mjs > "$work/developer-pages.mjs" 2> /dev/null && [[ -s "$work/developer-pages.mjs" ]] \
    || refuse DEVELOPER_PAGES_SCRIPT_MISSING "main in $mirror has no scripts/operations/developer-pages.mjs" 70
  chmod 0755 "$work" && chmod 0644 "$work/developer-pages.mjs"
  echo "OPS_DEVPAGES_RELEASE ${serving##*/}"
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings "$work/developer-pages.mjs" "$modules" "$database" "$config" 2>&1 | cut -c1-600
  status="${PIPESTATUS[0]}"
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == tool-context ]]; then
  tool_context_since=""
  IFS= read -r -t 2 tool_context_since || true
  tool_context_since="${tool_context_since//[[:space:]]/}"
  [[ -z "$tool_context_since" ]] || tool_context_since="$(start_time_in_utc "$tool_context_since")" || refuse TOOLCTX_SINCE_INVALID "the time to start from must look like 2026-12-20T01:15Z or 2026-12-20T10:15+09:00"
  tool_context_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

recall_use_report() {
  if [[ ! -e "$recall_use" ]]; then
    echo "OPS_RECALL_USE none"
    return 0
  fi
  "$node_bin" --input-type=module -e '
import { readFileSync } from "node:fs";
const rounds = readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const dayMs = 86_400_000;
const jstMs = 32_400_000;
const monday = (at) => {
  const local = Date.parse(at) + jstMs;
  const weekday = (new Date(local).getUTCDay() + 6) % 7;
  return new Date(local - weekday * dayMs).toISOString().slice(0, 10);
};
const weeks = new Map();
for (const { at, passages } of rounds) {
  const week = monday(at);
  const sum = weeks.get(week) ?? { week, rounds: 0, passages: 0, judged: 0, used: 0, cited: 0 };
  sum.rounds += 1;
  sum.passages += passages.length;
  sum.judged += passages.filter(({ used }) => used !== null).length;
  sum.used += passages.filter(({ used }) => used === true).length;
  sum.cited += passages.filter(({ cited }) => cited === true).length;
  weeks.set(week, sum);
}
for (const week of weeks.values()) console.log(`OPS_RECALL_USE_WEEK ${JSON.stringify(week)}`);
for (const { at, runId, passages } of rounds.slice(-40))
  console.log(`OPS_RECALL_USE_ROUND ${JSON.stringify({ at, runId, used: passages.map(({ used }) => used), cited: passages.map(({ cited }) => cited) })}`);
' "$recall_use" || refuse RECALL_USE_UNREADABLE "$recall_use could not be read" 70
}

if [[ "$action" == recall-use ]]; then
  recall_use_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == action-ledger ]]; then
  action_ledger_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == request-shapes-restore ]]; then
  [[ -f "$backup_settings" ]] || refuse BACKUP_NOT_INSTALLED "no $backup_settings; install it with scripts/operations/backup/install-backup.sh" 70
  [[ -x "$node_bin" && -f "$database" ]] || refuse RESTORE_DATABASE_MISSING "$node_bin or $database is missing" 70
  restore_input=""
  IFS= read -r -t 2 restore_input || true
  restore_input="${restore_input//[[:space:]]/}"
  [[ -z "$restore_input" || "$restore_input" =~ ^[0-9a-f]{8}(:apply)?$ ]] || refuse RESTORE_INPUT_INVALID "give nothing to list snapshots, a snapshot id to count, or <id>:apply to insert" 64
  restore_snapshot="${restore_input%%:*}"
  restore_apply=0
  [[ "$restore_input" == *:apply ]] && restore_apply=1
  [[ "$restore_apply" == 1 ]] && take_lock
  restore_root="$("$python_bin" -I -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["workRoot"])' "$backup_settings")" || refuse RESTORE_WORK_ROOT_MISSING "the backup settings name no workRoot" 70
  restore_work="$(mktemp -d -p "$restore_root" shapes-restore.XXXXXX)" || refuse RESTORE_WORK_ROOT_MISSING "cannot make a work directory under the backup work root" 70
  trap 'rm -rf "$restore_work"' EXIT
  "$python_bin" -I - "$backup_settings" "$restore_snapshot" "$restore_work" "$database" <<'PY' || refuse RESTORE_SNAPSHOT_FAILED "see OPS_RESTORE_ lines" 70
import json, os, re, shutil, subprocess, sys
from pathlib import Path
settings_path, snapshot, work, database = sys.argv[1:5]
settings = json.load(open(settings_path, encoding="utf-8"))
environment = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root", "RESTIC_REPOSITORY": str(settings.get("repository", "")), "RESTIC_PASSWORD_FILE": str(settings.get("passwordFile", "")), "RCLONE_CONFIG": str(settings.get("rcloneConfig", "")), "RESTIC_CACHE_DIR": str(Path(str(settings.get("workRoot", "/tmp"))) / "cache")}
restic = settings.get("resticPath", "/usr/bin/restic")
safe = lambda value: re.sub(r"[^A-Za-z0-9:._-]", "", str(value))[:64]
def call(arguments):
    result = subprocess.run([restic, *arguments], env=environment, capture_output=True, text=True, timeout=3600)
    if result.returncode != 0:
        print("OPS_RESTORE_RESTIC_FAILED exit=%d" % result.returncode)
        sys.exit(1)
    return result.stdout
if not snapshot:
    for row in json.loads(call(["snapshots", "--json"]) or "[]"):
        print("OPS_RESTORE_SNAPSHOT %s %s %s" % (safe(row.get("short_id")), safe(row.get("time")), ",".join(safe(tag) for tag in row.get("tags") or [] if not str(tag).startswith("auto-"))))
    sys.exit(0)
needed = os.path.getsize(database) * 2
free = shutil.disk_usage(work).free
print("OPS_RESTORE_DISK free_mb=%d needed_mb=%d" % (free // 1048576, needed // 1048576))
if free < needed:
    print("OPS_RESTORE_DISK_SHORT")
    sys.exit(1)
target = Path(work) / "snapshot"
target.mkdir(mode=0o700)
call(["restore", snapshot, "--target", str(target), "--include", str(Path(str(settings["workRoot"])) / "replica" / "state" / "data" / "product.sqlite")])
found = [path for path in target.rglob("product.sqlite") if path.parent.name == "data" and path.parent.parent.name == "state"]
if len(found) != 1:
    print("OPS_RESTORE_DATABASE_NOT_FOUND found=%d" % len(found))
    sys.exit(1)
os.replace(found[0], Path(work) / "restored.sqlite")
shutil.rmtree(target)
print("OPS_RESTORE_RESTORED snapshot=%s mb=%d" % (safe(snapshot), os.path.getsize(Path(work) / "restored.sqlite") // 1048576))
PY
  if [[ -z "$restore_snapshot" ]]; then
    echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    exit 0
  fi
  "$chown_bin" -R "$service_account" "$restore_work" || refuse RESTORE_CHOWN_FAILED "could not hand the restored copy to $service_account" 70
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
const [productPath, restoredPath, apply] = process.argv.slice(1);
const database = new DatabaseSync(productPath);
database.exec("PRAGMA busy_timeout = 30000");
database.exec("PRAGMA foreign_keys = ON");
database.prepare("ATTACH DATABASE ? AS restored").run(restoredPath);
const key = ["owner_id", "agent_id", "run_id", "invocation_id"];
const matches = (left, right) => key.map((column) => `${left}.${column} = ${right}.${column}`).join(" AND ");
const columns = (schema, table) => database.prepare(`SELECT name FROM ${schema}.pragma_table_info(?)`).all(table).map(({ name }) => name);
const missingUsage = () => database.prepare("SELECT substr(u.occurred_at, 1, 10) AS day, count(*) AS n FROM main.model_usage_observations u WHERE NOT EXISTS (SELECT 1 FROM main.model_request_shapes s WHERE " + matches("s", "u") + ") GROUP BY 1 ORDER BY 1 DESC LIMIT 21").all();
console.log(`OPS_RESTORE_USAGE_WITHOUT_SHAPES_BEFORE ${JSON.stringify(missingUsage())}`);
const tables = ["model_request_shapes", "model_request_parts"];
const plan = tables.map((table) => {
  const kept = new Set(columns("main", table));
  const shared = columns("restored", table).filter((name) => kept.has(name));
  const eligible = `FROM restored.${table} r WHERE EXISTS (SELECT 1 FROM main.model_usage_observations u WHERE ${matches("u", "r")}) AND NOT EXISTS (SELECT 1 FROM main.${table} m WHERE ${matches("m", "r")})`;
  const counts = database.prepare(`SELECT (SELECT count(*) FROM restored.${table}) AS in_snapshot, (SELECT count(*) FROM main.${table}) AS in_production, (SELECT count(*) ${eligible}) AS to_insert, (SELECT min(u.occurred_at) FROM main.model_usage_observations u WHERE EXISTS (SELECT 1 FROM restored.${table} r WHERE ${matches("r", "u")})) AS snapshot_first, (SELECT max(u.occurred_at) FROM main.model_usage_observations u WHERE EXISTS (SELECT 1 FROM restored.${table} r WHERE ${matches("r", "u")})) AS snapshot_last`).get();
  console.log(`OPS_RESTORE_TABLE ${JSON.stringify({ table, columns: shared.length, ...counts })}`);
  return { table, shared, eligible };
});
if (apply === "1") {
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const { table, shared, eligible } of plan) {
      const list = shared.join(", ");
      const inserted = database.prepare(`INSERT OR IGNORE INTO main.${table} (${list}) SELECT ${shared.map((name) => `r.${name}`).join(", ")} ${eligible}`).run().changes;
      console.log(`OPS_RESTORE_INSERTED ${table} ${inserted}`);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    console.log(`OPS_RESTORE_ROLLED_BACK ${String(error?.code ?? "UNKNOWN")}`);
    process.exit(1);
  }
  console.log(`OPS_RESTORE_USAGE_WITHOUT_SHAPES_AFTER ${JSON.stringify(missingUsage())}`);
}
database.exec("DETACH DATABASE restored");
' "$database" "$restore_work/restored.sqlite" "$restore_apply" 2>&1 | cut -c1-8000
  [[ "${PIPESTATUS[0]}" == 0 ]] || refuse RESTORE_INSERT_FAILED "see OPS_RESTORE_ lines" 70
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == inbox-requeue ]]; then
  [[ -x "$node_bin" && -f "$database" ]] || refuse INBOX_REQUEUE_DATABASE_MISSING "$node_bin or $database is missing" 70
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
const database = new DatabaseSync(process.argv[1]);
database.exec("PRAGMA busy_timeout = 10000");
const groups = database.prepare("SELECT source_kind AS source, COALESCE(reason_code, '"'"'unknown'"'"') AS reason, summary_ref IS NOT NULL AS kept, count(*) AS n FROM inbox_events WHERE status = '"'"'failed'"'"' GROUP BY 1, 2, 3 ORDER BY 4 DESC").all();
console.log(`OPS_INBOX_UNHANDLED ${JSON.stringify(groups)}`);
const now = new Date().toISOString();
const moved = database.prepare("UPDATE inbox_events SET status = '"'"'queued'"'"', failures = 0, not_before = NULL, outcome = NULL, reason_code = NULL, run_id = NULL, updated_at = ? WHERE status = '"'"'failed'"'"' AND (summary_ref IS NOT NULL OR source_kind = '"'"'mail'"'"')").run(now).changes;
console.log(`OPS_INBOX_REQUEUED ${moved}`);
' "$database" 2>&1 | cut -c1-8000
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == model-wait ]]; then
  model_wait_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

chat_apps_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_CHAT_APPS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const report = (name, sql) => {
  let rows;
  try {
    rows = database.prepare(sql).all();
  } catch (error) {
    console.log(`OPS_CHAT_APPS ${name} ERROR ${error.message}`);
    return;
  }
  console.log(`OPS_CHAT_APPS ${name} rows=${rows.length}`);
  for (const row of rows) console.log(`OPS_CHAT_APPS ${name} ${JSON.stringify(row)}`);
};
report("connections", "SELECT app, status, connected_at, updated_at FROM chat_app_connections ORDER BY app");
report("received_by_utc_day", "SELECT app, substr(received_at, 1, 10) AS day, status, count(*) AS messages FROM chat_app_messages GROUP BY 1, 2, 3 ORDER BY 1, 2, 3");
report("deliveries", "SELECT t.app, d.kind, d.state, d.reason_code, count(*) AS n, max(d.updated_at) AS last_at FROM chat_app_deliveries d JOIN chat_app_turns t ON t.run_id = d.run_id GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4");
JS
  ) 2>&1
}

app_tools_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_APP_TOOLS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const report = (name, prefix, fields) => {
  const rows = database
    .prepare("SELECT value_json FROM product_state_records WHERE substr(key, 1, ?) = ?")
    .all(prefix.length, prefix)
    .map(({ value_json }) => JSON.parse(value_json))
    .map((value) => Object.fromEntries(fields.map((field) => [field, value[field] ?? null])))
    .map((value) => JSON.stringify(value))
    .sort();
  console.log(`OPS_APP_TOOLS ${name} rows=${rows.length}`);
  for (const row of rows) console.log(`OPS_APP_TOOLS ${name} ${row}`);
};
report("listed", "app-tools-listed:", ["app", "labels"]);
report("read", "app-tool-reading:", ["app", "label", "reading", "tool", "confidence"]);
report("agreed", "app-tool-agreed:", ["app", "tool"]);
report("words", "app-tool-words:", ["app", "tool", "words"]);
JS
  ) 2>&1
}

if [[ "$action" == app-tools ]]; then
  app_tools_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == chat-apps ]]; then
  chat_apps_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

push_history_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_PUSHES unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const report = (name, sql) => {
  let rows;
  try {
    rows = database.prepare(sql).all();
  } catch (error) {
    console.log(`OPS_PUSHES ${name} ERROR ${error.message}`);
    return;
  }
  console.log(`OPS_PUSHES ${name} rows=${rows.length}`);
  for (const row of rows) console.log(`OPS_PUSHES ${name} ${JSON.stringify(row)}`);
};
report("queued", `SELECT o.created_at AS queued_at, a.updated_at AS settled_at, a.status, a.last_code AS code, o.kind,
    substr(o.source_key, 1, instr(o.source_key, ':') - 1) AS source,
    CASE WHEN o.source_key LIKE '%:unconfirmed' THEN 'unconfirmed' WHEN o.source_key LIKE '%:failed' THEN 'failed' WHEN o.source_key LIKE '%:completed' THEN 'completed' END AS run_end,
    o.thread_id IN (SELECT thread_id FROM main_threads) AS in_main,
    (SELECT t.origin FROM threads t WHERE t.id = o.thread_id) AS thread_origin,
    (SELECT m.role || '/' || m.message_status || CASE WHEN m.internal = 1 THEN '/hidden' ELSE '/shown' END FROM thread_messages m WHERE m.id = o.source_ref) AS message,
    (SELECT m.committed_at FROM thread_messages m WHERE m.id = o.source_ref) AS message_at
  FROM web_push_outbox o JOIN web_push_attempts a ON a.owner_id = o.owner_id AND a.agent_id = o.agent_id AND a.source_key = o.source_key
  WHERE a.status <> 'suppressed' ORDER BY o.created_at`);
report("held_back_by_utc_day", `SELECT substr(o.created_at, 1, 10) AS day, o.kind, count(*) AS n
  FROM web_push_outbox o JOIN web_push_attempts a ON a.owner_id = o.owner_id AND a.agent_id = o.agent_id AND a.source_key = o.source_key
  WHERE a.status = 'suppressed' GROUP BY 1, 2 ORDER BY 1, 2`);
report("system_line", `SELECT m.committed_at AS said_at, m.thread_id IN (SELECT thread_id FROM main_threads) AS in_main,
    m.message_status AS status, CASE WHEN m.internal = 1 THEN 'hidden' ELSE 'shown' END AS seen
  FROM thread_messages m WHERE m.id LIKE 'message:notice:%' ORDER BY m.committed_at`);
JS
  ) 2>&1
  "$journalctl_bin" -u "$unit" --since "14 days ago" --no-pager -q -o cat 2>/dev/null \
    | grep -F '"event":"apple-push.delivery"' | grep -F '"pushType":"alert"' | grep -vE '"outcome":"(badge|reminder|approval|run)\.' \
    | grep -oE '"(timestamp|outcome|code)":"[A-Za-z0-9_.:+-]*"' | paste -sd' ' | sed 's/ "timestamp"/\n"timestamp"/g' | sed 's/^/OPS_PUSHES direct /' || true
  for tag in himawari-follow-check himawari-backup himawari-backup-maintain himawari-backup-drill himawari-restore-drill himawari-backup-check himawari-outage-push magpie-update-push himawari-testflight-push; do
    "$journalctl_bin" -t "$tag" --since "14 days ago" --no-pager -q -o short-iso 2>/dev/null \
      | sed -nE 's/^([0-9T:+-]+) .*(BACKUP_ALERT_SENT [a-z]+|BACKUP_ALERT_FAILED [A-Za-z0-9_=]+|BACKUP_FOLLOW_BEHIND|"command":"push\.[a-z]+".*"state":"[a-z]+").*/\1 \2/p' \
      | cut -c1-200 | awk -v tag="$tag" '$2 == "BACKUP_FOLLOW_BEHIND" { if (!behind++) first = $1; last = $1; next } { print "OPS_PUSHES alert " tag " " $0 } END { if (behind) print "OPS_PUSHES behind " tag " checks=" behind " first=" first " last=" last }' || true
  done
}

if [[ "$action" == push-history ]]; then
  push_history_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

voice_calls_report() {
  if [[ ! -x "$node_bin" || ! -f "$database" ]]; then
    echo "OPS_VOICE_CALLS unavailable node=$node_bin database=$database"
    return
  fi
  (cd /tmp && "$node_bin" --no-warnings - "$database" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(process.argv[2], { readOnly: true });
const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
const rows = database.prepare("SELECT substr(id, 1, 8) AS call, asked_at, ready_at, ended_at, end_reason, metered_micros FROM voice_calls WHERE asked_at >= ? ORDER BY asked_at").all(since);
console.log(`OPS_VOICE_CALLS rows=${rows.length}`);
for (const row of rows) console.log(`OPS_VOICE_CALLS ${JSON.stringify(row)}`);
JS
  ) 2>&1
  "$journalctl_bin" -u "$unit" --since "7 days ago" --no-pager -q -o cat 2>/dev/null \
    | sed -E 's/^<[0-9]>//' | grep -E '"event":"(device\.standby|voice_call\.(ended|phone|failed|sight)|voice-call\.asked_ahead|model\.asked_again)"' | sed 's/^/OPS_VOICE_CALL_LOG /' | tail -200
}

if [[ "$action" == voice-calls ]]; then
  voice_calls_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

speech_probe() {
  local serving speech
  serving="$(serving_release)"
  [[ -n "$serving" ]] || refuse SPEECH_PROBE_RELEASE_UNKNOWN "$unit_path names no release under $install_root/releases" 70
  speech="$(find "$serving" -maxdepth 8 -type d -path '*/node_modules/@himawari-agent/platform-node/dist/speech' 2> /dev/null | head -1)"
  [[ -n "$speech" ]] || refuse SPEECH_PROBE_NOT_IN_RELEASE "$serving has no platform-node/dist/speech" 70
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git -C "$mirror" archive main scripts/operations/speech-probe.mjs test/fixtures/speech/low-then-high.m4a 2> /dev/null | tar -x -C "$work" 2> /dev/null \
    || refuse SPEECH_PROBE_SCRIPT_MISSING "main in $mirror has no scripts/operations/speech-probe.mjs" 70
  "$runuser_bin" -u "$service_account" -- env -i "$node_bin" --no-warnings --input-type=module - \
    "$speech" "$state_root/state" "$(base64 < "$work/test/fixtures/speech/low-then-high.m4a" | tr -d '\n')" "${HIMAWARI_OPS_SPEECH_SOURCE:-}" \
    < "$work/scripts/operations/speech-probe.mjs" 2>&1
}

if [[ "$action" == speech-probe ]]; then
  take_lock
  speech_probe
  status=$?
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit "$status"
fi

if [[ "$action" == disk-use ]]; then
  disk_use_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == db-size ]]; then
  db_size_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == developer-numbers ]]; then
  developer_numbers_report
  app_health_report
  phone_errands_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

answer_help_report() {
  "$journalctl_bin" -u "$unit" --since "7 days ago" --no-pager -q -o cat 2>/dev/null |
    sed -nE 's/^\{"timestamp":"([0-9TZ:.-]+)",.*"event":"model\.(other_route_asked|thinking_stopped|asked_again_with_recall|call_written_in_thought|went_round_in_circles)","runId":"([A-Za-z0-9:_-]+)".*/OPS_TIMELINE_ANSWER_HELP at=\1 what=\2 run=\3/p' || true
}

if [[ "$action" == run-timeline ]]; then
  timeline_at=""
  IFS= read -r -t 2 timeline_at || true
  timeline_at="${timeline_at//[[:space:]]/}"
  [[ -z "$timeline_at" ]] || timeline_at="$(start_time_in_utc "$timeline_at")" || refuse TIMELINE_AT_INVALID "the time to start from must look like 2026-12-07T00:00Z or 2026-12-07T09:00+09:00"
  run_timeline_report
  answer_help_report
  [[ -z "$timeline_at" ]] || window_failures_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == deploy-host ]]; then
  deploy_host_report
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

if [[ "$action" == senses ]]; then
  sealed senses
  echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  exit 0
fi

summary
sealed
echo "OPS_DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)"
