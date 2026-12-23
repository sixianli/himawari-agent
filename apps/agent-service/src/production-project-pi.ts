import { createHash } from "node:crypto";
import type { RemotePi, RemotePiChunk, RemotePiPrompt } from "@himawari-agent/runtime-pi";
import {
  ANY_PUBLIC_SITE,
  PROJECT_RELAY_HOST,
  type ProjectLine,
  UserComputerError,
  type UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";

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

export interface ProjectPiSettings {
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
const RETRY_MS = 2_000;
const UNREACHABLE_MS = 10 * 60_000;
const WAITING_CODES = new Set(["COMPUTER_WAITING_FOR_MEMORY", "COMPUTER_WAITING_FOR_DISK"]);
const RETRIED_CODES = new Set(["COMPUTER_UNAVAILABLE", "COMPUTER_START_FAILED"]);
const HEADER_END = 10;

const PI_SETTINGS = JSON.stringify({ retry: { maxRetries: 8 } });

const CONTROL = String.raw`
set -eu
state="$HOME/.himawari"
live="\${HIMAWARI_PI_LIVE:-/run/himawari}"
mkdir -p "$state" "$live" "$HOME/work"
alive() {
  [ -s "$live/pi.pid" ] && grep -qszxF "HIMAWARI_PROJECT_PI=$live" "/proc/$(cat "$live/pi.pid")/environ"
}
marked() {
  for entry in /proc/[0-9]*/environ; do
    tr '\0' '\n' < "$entry" 2>/dev/null | grep -qxF "HIMAWARI_PROJECT_PI=$live" || continue
    pid="\${entry#/proc/}"
    echo "\${pid%/environ}"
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
    settings="$1" model="$2" thinking="$3" instructions="$4"
    if alive && [ "$(cat "$live/settings" 2>/dev/null)" = "$settings" ]; then cat > /dev/null; echo kept; exit 0; fi
    quit
    mkdir -p "$HOME/.pi/agent"
    cat > "$HOME/.pi/agent/models.json"
    [ -e "$HOME/.pi/agent/settings.json" ] || printf '%s' '${PI_SETTINGS}' > "$HOME/.pi/agent/settings.json"
    printf '%s' "$instructions" > "$state/instructions.md"
    rm -f "$live/pi.in"
    mkfifo "$live/pi.in"
    cd "$HOME/work"
    HIMAWARI_PROJECT_PI="$live" PI_SKIP_VERSION_CHECK=1 setsid pi --mode rpc --approve \
      --provider ${PROVIDER} --model "$model" --thinking "$thinking" \
      --session-dir "$state/sessions" --session-id himawari \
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
    for _ in 1 2 3; do
      pids="$(marked)"
      [ -n "$pids" ] || break
      kill -KILL $pids 2>/dev/null || true
      sleep 0.2
    done
    rm -f "$live/pi.pid"
    echo killed
    ;;
esac
`.replaceAll("\\${", "${");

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

const paused = (milliseconds: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", done, { once: true });
  });

export class ProjectPi implements RemotePi {
  readonly #options: ProjectPiOptions;
  readonly #line: ProjectLine;
  readonly #settings: ProjectPiSettings;

  constructor(options: ProjectPiOptions, line: ProjectLine, settings: ProjectPiSettings) {
    this.#options = options;
    this.#line = line;
    this.#settings = settings;
  }

  async begin(prompt: RemotePiPrompt, signal: AbortSignal): Promise<void> {
    const configured = models(this.#settings);
    const { model, thinkingLevel, instructions } = this.#settings;
    const version = createHash("sha256")
      .update(JSON.stringify([configured, thinkingLevel, instructions]))
      .digest("hex");
    await this.#call(["open", version, model.id, thinkingLevel, instructions], {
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
    await this.#call(["send", prompt.id], {
      stdin: record({
        id: prompt.id,
        type: "prompt",
        message: prompt.message,
        streamingBehavior: "steer",
        ...images(prompt),
      }),
    });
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
    let unreachableSince: number | undefined;
    for (;;) {
      signal?.throwIfAborted();
      try {
        const result = await this.#options.computers.exec({
          ownerId: this.#line.ownerId,
          project: { project: this.#line.project, line: this.#line.line },
          argv: ["bash", "-c", CONTROL, "himawari-pi", ...argv],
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
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof UserComputerError)) throw error;
        const waiting = options.waits === true && WAITING_CODES.has(error.code);
        if (!waiting && !RETRIED_CODES.has(error.code)) throw error;
        const now = this.#options.now();
        unreachableSince = waiting ? undefined : (unreachableSince ?? now);
        if (
          unreachableSince !== undefined &&
          now - unreachableSince >= (this.#options.unreachableMs ?? UNREACHABLE_MS)
        )
          throw error;
        this.#options.onWaiting?.(this.#line, error.code);
        await paused(this.#options.retryMs ?? RETRY_MS, signal);
      }
    }
  }
}
