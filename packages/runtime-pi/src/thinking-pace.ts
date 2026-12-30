import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { SILENT_AFTER_MS } from "@himawari-agent/application/runtime-port";

export interface ThinkingLimits {
  readonly otherRouteAfterMs: number;
  readonly tellThoughtAfterMs: number;
  readonly tellThoughtAgainAfterMs: number;
  readonly stopThinkingAfterMs: number;
}

export const THINKING_LIMITS: ThinkingLimits = Object.freeze({
  otherRouteAfterMs: SILENT_AFTER_MS,
  tellThoughtAfterMs: 6_000,
  tellThoughtAgainAfterMs: 10_000,
  stopThinkingAfterMs: 20_000,
});

export interface CallLimits extends ThinkingLimits {
  readonly noAnswerAfterMs: number;
}

export const CALL_LIMITS: CallLimits = Object.freeze({
  ...THINKING_LIMITS,
  otherRouteAfterMs: 2_500,
  stopThinkingAfterMs: 8_000,
  noAnswerAfterMs: 8_000,
});

const thoughtIn = ({ content }: AssistantMessage): string =>
  content.flatMap((part) => (part.type === "thinking" ? [part.thinking] : [])).join("\n");

export class ThinkingPace {
  readonly #limits: ThinkingLimits;
  readonly #stop: (() => void) | undefined;
  readonly #tell: ((thought: string, signal: AbortSignal) => Promise<string | null>) | undefined;
  readonly #show: (words: string | null) => void;
  readonly #ended = new AbortController();
  #tellAt: number;
  #telling = false;
  #thinking = false;
  #opened = false;
  #shown = false;
  #stopped = false;
  #stopTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: {
    readonly limits: ThinkingLimits;
    readonly startedAt: number;
    readonly stop?: () => void;
    readonly tell?: (thought: string, signal: AbortSignal) => Promise<string | null>;
    readonly show: (words: string | null) => void;
  }) {
    this.#limits = options.limits;
    this.#stop = options.stop;
    this.#tell = options.tell;
    this.#show = options.show;
    this.#tellAt = options.startedAt + options.limits.tellThoughtAfterMs;
  }

  heard(event: AssistantMessageEvent): void {
    if (event.type === "thinking_start" || event.type === "thinking_delta") {
      this.#keepThinking();
      if (event.type === "thinking_delta") this.#tellThought(event.partial);
    } else if (event.type === "text_start" || event.type === "toolcall_start") {
      this.#stopWaiting();
      if (event.type === "text_start") this.#opened = true;
    }
  }

  messageEnded(): void {
    this.#stopWaiting();
  }

  end(): void {
    this.#stopWaiting();
    this.#ended.abort();
  }

  #keepThinking(): void {
    this.#thinking = true;
    if (this.#stop === undefined || this.#stopped || this.#stopTimer !== undefined) return;
    this.#stopTimer = setTimeout(() => {
      this.#stopTimer = undefined;
      if (!this.#thinking) return;
      this.#stopped = true;
      this.#stop?.();
    }, this.#limits.stopThinkingAfterMs);
  }

  #stopWaiting(): void {
    clearTimeout(this.#stopTimer);
    this.#stopTimer = undefined;
    this.#thinking = false;
    if (!this.#shown) return;
    this.#shown = false;
    this.#show(null);
  }

  #tellThought(partial: AssistantMessage): void {
    if (this.#tell === undefined || this.#opened || this.#telling) return;
    if (performance.now() < this.#tellAt) return;
    const thought = thoughtIn(partial).trim();
    if (thought === "") return;
    this.#telling = true;
    this.#tellAt = performance.now() + this.#limits.tellThoughtAgainAfterMs;
    void this.#tell(thought, this.#ended.signal)
      .then((words) => {
        if (words === null || !this.#thinking || this.#ended.signal.aborted) return;
        this.#shown = true;
        this.#show(words);
      })
      .catch(() => undefined)
      .finally(() => {
        this.#telling = false;
      });
  }
}
