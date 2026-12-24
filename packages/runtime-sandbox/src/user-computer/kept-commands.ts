import { createHash } from "node:crypto";
import type { UserComputerExecResult } from "./types.ts";

export const KEPT_COMMANDS_DIRECTORY = "/var/tmp/himawari-commands";
export const EXEC_ID_VARIABLE = "HIMAWARI_EXEC_ID";
const HEADER_LIMIT_BYTES = 64;
const TAKEN_KEEP_MINUTES = 10;
const PROCESS_WAIT_SECONDS = 10;
const NAME = "himawari-kept";

export function keptCommandId(ownerId: string, draft: string, keep: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["himawari-kept-command", ownerId, draft, keep]))
    .digest("hex")
    .slice(0, 32);
}

const ALIVE = `alive() {
  case "$(tr '\\0' '\\n' <"/proc/$1/environ" 2>/dev/null)" in
    *"${EXEC_ID_VARIABLE}=$2"*) return 0 ;;
    *) return 1 ;;
  esac
}`;

const RUN_SCRIPT = `dir=$1 limit=$2 seconds=$3 after=$4
shift 4
keep_output() { head -c "$limit" >"$1"; cat >/dev/null; }
{
  {
    timeout -k "$after" "$seconds" "$@" 3>&-
    echo $? >"$dir/status"
  } 2>&1 1>&3 3>&- | keep_output "$dir/err" 3>&-
} 3>&1 | keep_output "$dir/out"
mv "$dir/status" "$dir/code"
find "\${dir%/*}" -mindepth 2 -maxdepth 2 -name taken -mmin +${TAKEN_KEEP_MINUTES} -exec sh -c 'rm -rf "\${1%/*}"' sh {} \\; >/dev/null 2>&1 &`;

const HANDLE_SCRIPT = `mode=$1 dir=$2 limit=$3 seconds=$4 after=$5 run=$6
shift 6
${ALIVE}
started=no
if [ "$mode" = start ]; then
  mkdir -p "\${dir%/*}"
  if mkdir -m 700 "$dir" 2>/dev/null; then
    setsid sh -c "$run" ${NAME} "$dir" "$limit" "$seconds" "$after" "$@" </dev/null >/dev/null 2>&1 &
    pid=$!
    echo "$pid" >"$dir/pid"
    wait "$pid"
    started=yes
  fi
fi
if [ "$started" = no ] && [ -d "$dir" ]; then
  tries=0
  while [ ! -s "$dir/pid" ] && [ ! -e "$dir/code" ] && [ "$tries" -lt ${PROCESS_WAIT_SECONDS} ]; do
    sleep 1
    tries=$((tries + 1))
  done
  pid=$(cat "$dir/pid" 2>/dev/null)
  if [ ! -e "$dir/code" ] && [ -n "$pid" ] && alive "$pid" "\${dir##*/}"; then
    while [ ! -e "$dir/code" ] && kill -0 "$pid" 2>/dev/null; do sleep 1; done
  fi
fi
[ "$mode" = watch ] && exit 0
if [ -e "$dir/code" ]; then
  printf 'done %s\\n' "$(cat "$dir/code")"
  cat "$dir/out"
  cat "$dir/err" >&2
  : >"$dir/taken"
elif [ -d "$dir" ]; then
  printf 'lost\\n'
else
  printf 'missing\\n'
fi`;

const LIST_SCRIPT = `${ALIVE}
for dir in "$1"/*/; do
  dir=\${dir%/}
  [ -d "$dir" ] && [ ! -e "$dir/code" ] || continue
  pid=$(cat "$dir/pid" 2>/dev/null)
  [ -n "$pid" ] && alive "$pid" "\${dir##*/}" && echo "\${dir##*/}"
done
exit 0`;

function handle(
  mode: "start" | "attach" | "watch",
  id: string,
  limits: { readonly outputBytes: number; readonly seconds: number; readonly killAfter: number },
  argv: readonly string[],
  directory: string,
): readonly string[] {
  return [
    "sh",
    "-c",
    HANDLE_SCRIPT,
    NAME,
    mode,
    `${directory}/${id}`,
    String(limits.outputBytes + 1),
    String(limits.seconds),
    String(limits.killAfter),
    RUN_SCRIPT,
    ...argv,
  ];
}

export function startKeptCommand(
  input: {
    readonly id: string;
    readonly argv: readonly string[];
    readonly seconds: number;
    readonly killAfter: number;
    readonly outputBytes: number;
  },
  directory = KEPT_COMMANDS_DIRECTORY,
): readonly string[] {
  return handle("start", input.id, input, input.argv, directory);
}

const NO_LIMITS = { outputBytes: 0, seconds: 0, killAfter: 0 };

export function attachKeptCommand(
  id: string,
  directory = KEPT_COMMANDS_DIRECTORY,
): readonly string[] {
  return handle("attach", id, NO_LIMITS, [], directory);
}

export function watchKeptCommand(
  id: string,
  directory = KEPT_COMMANDS_DIRECTORY,
): readonly string[] {
  return handle("watch", id, NO_LIMITS, [], directory);
}

export function listKeptCommands(directory = KEPT_COMMANDS_DIRECTORY): readonly string[] {
  return ["sh", "-c", LIST_SCRIPT, NAME, directory];
}

export function keptCommandIds(output: string): readonly string[] {
  return output.split("\n").filter((line) => /^[a-f0-9]{32}$/.test(line));
}

export function keptOutputLimit(outputBytes: number): number {
  return outputBytes + 1 + HEADER_LIMIT_BYTES;
}

export type KeptCommandOutcome =
  | { readonly state: "done"; readonly result: UserComputerExecResult }
  | { readonly state: "lost" | "missing" | "unanswered" };

export function readKeptCommand(
  collected: { readonly stdout: Uint8Array; readonly stderr: Uint8Array },
  outputBytes: number,
): KeptCommandOutcome {
  const head = Buffer.from(collected.stdout.subarray(0, HEADER_LIMIT_BYTES));
  const end = head.indexOf(0x0a);
  const header = end < 0 ? "" : head.subarray(0, end).toString("utf8");
  if (header === "lost" || header === "missing") return { state: header };
  const exitCode = /^done (\d{1,3})$/.exec(header)?.[1];
  if (exitCode === undefined) return { state: "unanswered" };
  const stdout = collected.stdout.subarray(end + 1);
  return {
    state: "done",
    result: {
      exitCode: Number(exitCode),
      stdout: stdout.subarray(0, outputBytes),
      stderr: collected.stderr.subarray(0, outputBytes),
      truncated: stdout.byteLength > outputBytes || collected.stderr.byteLength > outputBytes,
    },
  };
}
