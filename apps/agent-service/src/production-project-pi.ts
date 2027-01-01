import { createHash } from "node:crypto";
import type { RemotePi, RemotePiChunk, RemotePiPrompt } from "@himawari-agent/runtime-pi";
import {
  ANY_PUBLIC_SITE,
  GITHUB_PLACEHOLDER_TOKEN,
  PROJECT_RELAY_HOST,
  type ProjectLine,
  type UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";
import { ACCEPTANCE_REPORT_TOOL } from "./project-acceptance-extension.js";
import { reachComputer } from "./project-computer-reach.js";
import { PROJECT_LETTER_TOOL, PROJECT_STEPS_TOOL } from "./project-letter-extension.js";

export interface ProjectPiModel {
  readonly id: string;
  readonly api: "anthropic-messages" | "openai-completions";
  readonly reasoning: boolean;
  readonly input: readonly ("text" | "image")[];
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly cost: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
  readonly compat?: Readonly<Record<string, unknown>>;
}

export interface ProjectPiCheck {
  readonly name: string;
  readonly commit: string;
}

export interface ProjectPiSettings {
  readonly check?: ProjectPiCheck;
  readonly extension: string;
  readonly session?: string;
  readonly model: ProjectPiModel;
  readonly thinkingLevel: string;
  readonly instructions: string;
}

export interface ProjectPiOptions {
  readonly computers: UserComputers;
  readonly now: () => number;
  readonly onWaiting?: (line: ProjectLine, code: string) => void;
  readonly retryMs?: number;
  readonly unreachableMs?: number;
}

const PROVIDER = "himawari";
const STAND_IN = "not-a-key";
const CALL_MS = 60_000;
const READ_WAIT_SECONDS = 20;
const READ_BYTES = 4 * 1024 * 1024;
const REPLY_BYTES = 64 * 1024;
const HEADER_END = 10;

const WORK_PLACE = "work";
export const PROGRAM_PLACE = "open";
const BROWSER_COMMAND = "/usr/local/bin/himawari-project-browser";
const BROWSER_SERVER = "browser";

export const PROJECT_PI_TOOLS = Object.freeze([
  "read",
  "write",
  "edit",
  "bash",
  "codemode",
  `mcp__${BROWSER_SERVER}__`,
  PROJECT_LETTER_TOOL,
  PROJECT_STEPS_TOOL,
  ACCEPTANCE_REPORT_TOOL,
]);

const PI_SETTINGS = JSON.stringify({ retry: { maxRetries: 8 } });

const browser = (exposure: "direct" | "codemode") =>
  JSON.stringify({
    mcpServers: {
      [BROWSER_SERVER]: {
        command: BROWSER_COMMAND,
        description: "真的浏览器：打开网页、点按钮、填表、截图，用来亲手试做好的网页",
        exposure,
      },
    },
  });

const CONTROL = String.raw`
set -eu
place="$1"; shift
state="$HOME/.himawari/$place"
root="\${HIMAWARI_PI_LIVE:-/run/himawari}"
live="$root/$place"
mkdir -p "$state" "$live" "$HOME/work"
alive() {
  [ -s "$live/pi.pid" ] && grep -qszxF "HIMAWARI_PROJECT_PI=$live" "/proc/$(cat "$live/pi.pid")/environ"
}
marks() {
  { grep -sazoH "^HIMAWARI_PROJECT_PI=$root/.*" /proc/[0-9]*/environ || true; } | tr '\0' '\n' |
    sed -n "s|^/proc/\([0-9]*\)/environ:HIMAWARI_PROJECT_PI=$root/|\1 |p"
}
marked() { marks | awk -v place="$place" '$2 == place { print $1 }'; }
left_behind() {
  marks | awk -v place="$place" '$2 != place && !(place == "${WORK_PLACE}" && $2 == "${PROGRAM_PLACE}") { print $1 }'
}
end_all() {
  for _ in 1 2 3; do
    pids="$("$1")"
    [ -n "$pids" ] || break
    kill -KILL $pids 2>/dev/null || true
    sleep 0.2
  done
}
quit() {
  alive || return 0
  kill -TERM "$(cat "$live/pi.pid")" 2>/dev/null || true
  for _ in $(seq 100); do alive || return 0; sleep 0.1; done
  kill -KILL "$(cat "$live/pi.pid")" 2>/dev/null || true
}
command="$1"; shift
case "$command" in
  open)
    settings="$1" model="$2" thinking="$3" instructions="$4" browser="$5" commit="$6" extension="$7" session="$8"
    end_all left_behind
    if alive && [ "$(cat "$live/settings" 2>/dev/null)" = "$settings" ]; then cat > /dev/null; echo kept; exit 0; fi
    quit
    if [ "$place" = "${WORK_PLACE}" ]; then
      agent="$HOME/.pi/agent"
      folder="$HOME/work"
      printf '%s' "$extension" > "$state/letters.js"
      set -- --approve --extension "$state/letters.js"
    else
      agent="$state/agent"
      folder="$HOME/check/$place"
      if [ ! -d "$folder/.git" ]; then
        rm -rf "$folder" "$folder.partial"
        mkdir -p "$HOME/check"
        if ! git -C "$HOME/work" cat-file -e "$commit^{commit}" 2>/dev/null; then
          git -C "$HOME/work" fetch -q origin "+refs/heads/*:refs/remotes/origin/*"
        fi
        git clone -q --no-checkout "$HOME/work" "$folder.partial"
        git -C "$folder.partial" checkout -q --detach "$commit"
        git -C "$folder.partial" remote remove origin
        git -C "$folder.partial" fetch -q "$HOME/work" "refs/remotes/origin/*:refs/remotes/origin/*"
        mv "$folder.partial" "$folder"
      fi
      printf '%s' "$extension" > "$state/acceptance.js"
      set -- --no-approve --no-context-files --no-skills --extension "$state/acceptance.js"
    fi
    for signed in name=Himawari email=himawari@localhost; do
      git config --global --get "user.\${signed%%=*}" > /dev/null || git config --global "user.\${signed%%=*}" "\${signed#*=}"
    done
    mkdir -p "$agent"
    cat > "$agent/models.json"
    [ -e "$agent/settings.json" ] || printf '%s' '${PI_SETTINGS}' > "$agent/settings.json"
    if [ -x "${BROWSER_COMMAND}" ] && [ ! -e "$agent/mcp.json" ]; then printf '%s' "$browser" > "$agent/mcp.json"; fi
    printf '%s' "$instructions" > "$state/instructions.md"
    rm -f "$live/pi.in"
    mkfifo "$live/pi.in"
    cd "$folder"
    HIMAWARI_PROJECT_PI="$live" PI_SKIP_VERSION_CHECK=1 GH_TOKEN='${GITHUB_PLACEHOLDER_TOKEN}' PI_CODING_AGENT_DIR="$agent" setsid pi --mode rpc "$@" \
      --provider ${PROVIDER} --model "$model" --thinking "$thinking" \
      --session-dir "$state/sessions" --session-id "$session" \
      --append-system-prompt "$state/instructions.md" \
      <> "$live/pi.in" >> "$state/pi.events" 2>> "$state/pi.err" &
    pid=$!
    echo "$pid" > "$live/pi.pid"
    while ! alive && kill -0 "$pid" 2>/dev/null; do sleep 0.02; done
    printf '%s' "$settings" > "$live/settings"
    echo started
    ;;
  begin)
    if [ "$(cat "$state/run" 2>/dev/null)" = "$1" ]; then cat > /dev/null; echo joined; exit 0; fi
    cat > "$live/prompt"
    : > "$state/pi.events"
    flock "$live/pi.in" sh -c 'cat "$1" > "$2"' send "$live/prompt" "$live/pi.in"
    printf '%s' "$1" > "$state/run"
    rm -f "$live/prompt" "$live/sent"
    echo begun
    ;;
  send)
    if [ -n "$1" ] && grep -qxF -- "$1" "$live/sent" 2>/dev/null; then cat > /dev/null; echo sent; exit 0; fi
    cat > "$live/record.$$"
    flock "$live/pi.in" sh -c 'cat "$1" > "$2"' send "$live/record.$$" "$live/pi.in"
    rm -f "$live/record.$$"
    [ -z "$1" ] || printf '%s\n' "$1" >> "$live/sent"
    echo sent
    ;;
  read)
    offset="$1" limit="$2" waits="$(($3 * 5))"
    while [ "$waits" -gt 0 ] && alive && [ "$(stat -c %s "$state/pi.events")" -le "$offset" ]; do
      sleep 0.2; waits=$((waits - 1))
    done
    if alive; then echo alive; else echo gone; fi
    tail -c "+$((offset + 1))" "$state/pi.events" | head -c "$limit"
    ;;
  kill)
    end_all marked
    rm -f "$live/pi.pid"
    echo killed
    ;;
esac
`.replaceAll("\\${", "${");

export const projectPiControl = (place: string, argv: readonly string[]): readonly string[] => [
  "bash",
  "-c",
  CONTROL,
  "himawari-pi",
  place,
  ...argv,
];

const FIRST_SESSION = "himawari";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const record = (value: Readonly<Record<string, unknown>>) =>
  new TextEncoder().encode(`${JSON.stringify(value)}\n`);

function images(prompt: RemotePiPrompt) {
  return prompt.images?.length
    ? { images: prompt.images.map((image) => ({ type: "image", ...image })) }
    : {};
}

function models(settings: ProjectPiSettings): string {
  const { model } = settings;
  const base = `http://${PROJECT_RELAY_HOST}`;
  return JSON.stringify({
    providers: {
      [PROVIDER]: {
        baseUrl: model.api === "anthropic-messages" ? base : `${base}/v1`,
        api: model.api,
        apiKey: STAND_IN,
        models: [model],
      },
    },
  });
}

export class ProjectPi implements RemotePi {
  readonly #options: ProjectPiOptions;
  readonly #line: ProjectLine;
  readonly #settings: ProjectPiSettings;

  constructor(options: ProjectPiOptions, line: ProjectLine, settings: ProjectPiSettings) {
    this.#options = options;
    this.#line = line;
    this.#settings = settings;
  }

  get #place(): string {
    return this.#settings.check?.name ?? WORK_PLACE;
  }

  async begin(prompt: RemotePiPrompt, signal: AbortSignal): Promise<void> {
    const configured = models(this.#settings);
    const { model, thinkingLevel, instructions } = this.#settings;
    const check = this.#settings.check;
    const opened = [
      model.id,
      thinkingLevel,
      instructions,
      browser(check ? "direct" : "codemode"),
      check?.commit ?? "",
      this.#settings.extension,
      this.#settings.session ?? FIRST_SESSION,
    ];
    const version = createHash("sha256")
      .update(JSON.stringify([configured, ...opened]))
      .digest("hex");
    await this.#call(["open", version, ...opened], {
      stdin: new TextEncoder().encode(configured),
      signal,
      waits: true,
    });
    await this.#call(["begin", prompt.id], {
      stdin: record({
        id: prompt.id,
        type: "prompt",
        message: prompt.message,
        streamingBehavior: "steer",
        ...images(prompt),
      }),
      signal,
    });
  }

  async steer(prompt: RemotePiPrompt): Promise<void> {
    await this.#call(["send", [prompt.id, ...(prompt.alsoCarries ?? [])].join("\n")], {
      stdin: record({
        id: prompt.id,
        type: "prompt",
        message: prompt.message,
        streamingBehavior: "steer",
        ...images(prompt),
      }),
    });
  }

  async interrupt(id: string): Promise<void> {
    await this.#call(["send", id], { stdin: record({ id, type: "abort" }) });
  }

  async stop(): Promise<void> {
    await this.#call(["send", ""], { stdin: record({ type: "clear_queue" }) });
    await this.#call(["send", ""], { stdin: record({ type: "abort" }) });
  }

  async kill(): Promise<void> {
    await this.#call(["kill"], {});
  }

  async read(offset: number, signal: AbortSignal): Promise<RemotePiChunk> {
    const output = await this.#call(
      ["read", String(offset), String(READ_BYTES), String(READ_WAIT_SECONDS)],
      { signal, bytes: READ_BYTES + REPLY_BYTES },
    );
    const end = output.indexOf(HEADER_END);
    return { alive: text(output.subarray(0, end)) === "alive", bytes: output.subarray(end + 1) };
  }

  async #call(
    argv: readonly string[],
    options: {
      readonly stdin?: Uint8Array;
      readonly signal?: AbortSignal;
      readonly bytes?: number;
      readonly waits?: boolean;
    },
  ): Promise<Uint8Array> {
    const { signal } = options;
    return reachComputer(
      async () => {
        const result = await this.#options.computers.exec({
          ownerId: this.#line.ownerId,
          project: { project: this.#line.project, line: this.#line.line },
          argv: projectPiControl(this.#place, argv),
          ...(options.stdin ? { stdin: options.stdin } : {}),
          allowedDomains: [ANY_PUBLIC_SITE],
          deadlineAt: new Date(this.#options.now() + CALL_MS).toISOString(),
          maxOutputBytes: options.bytes ?? REPLY_BYTES,
          ...(signal ? { signal } : {}),
        });
        if (result.exitCode !== 0)
          throw new Error(
            `PROJECT_PI_CONTROL_FAILED:${argv[0]}:${text(result.stderr).slice(-400)}`,
          );
        return result.stdout;
      },
      {
        now: this.#options.now,
        retryMs: this.#options.retryMs,
        unreachableMs: this.#options.unreachableMs,
        signal,
        waits: options.waits,
        onWaiting: (code) => this.#options.onWaiting?.(this.#line, code),
      },
    );
  }
}
