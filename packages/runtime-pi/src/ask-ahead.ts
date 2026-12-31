import { isDeepStrictEqual } from "node:util";
import type {
  AssistantMessageEventStream,
  Context,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { RuntimeProjectionImage } from "@himawari-agent/application/runtime-port";
import { replayableOptions } from "./cache-keepalive.js";

export interface SentenceAhead {
  readonly threadId: string;
  readonly runId: string;
  readonly messageId: string;
  readonly words: string;
  readonly occurredAt: string;
  readonly livePicture?: RuntimeProjectionImage | undefined;
}

export interface RoundRequest {
  readonly modelRef: string;
  readonly context: Context;
  readonly options: SimpleStreamOptions | undefined;
  readonly redactionRuleset: number | undefined;
}

export type RequestPart = "model" | "options" | "redaction" | "opening" | "tools" | "conversation";

export type AheadOutcome =
  | { readonly outcome: "adopted"; readonly askedMsAgo: number }
  | { readonly outcome: "dropped" }
  | { readonly outcome: "different"; readonly part: RequestPart };

const sentForm = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

const withoutTimes = (messages: Context["messages"]): unknown =>
  sentForm(messages.map(({ timestamp: _timestamp, ...message }) => message));

export function firstDifference(
  asked: RoundRequest,
  wanted: RoundRequest,
): RequestPart | undefined {
  if (asked.modelRef !== wanted.modelRef) return "model";
  if (asked.redactionRuleset !== wanted.redactionRuleset) return "redaction";
  if (!isDeepStrictEqual(replayableOptions(asked.options), replayableOptions(wanted.options)))
    return "options";
  if (asked.context.systemPrompt !== wanted.context.systemPrompt) return "opening";
  if (!isDeepStrictEqual(sentForm(asked.context.tools), sentForm(wanted.context.tools)))
    return "tools";
  return isDeepStrictEqual(
    withoutTimes(asked.context.messages),
    withoutTimes(wanted.context.messages),
  )
    ? undefined
    : "conversation";
}

export interface AheadAnswer<Target, Response> {
  readonly request: RoundRequest;
  readonly target: Target;
  readonly stream: AssistantMessageEventStream;
  readonly response: () => Response | undefined;
}

interface Asking<Target, Response> {
  readonly runId: string;
  readonly askedAt: number;
  readonly stop: AbortController;
  readonly answer: Promise<AheadAnswer<Target, Response> | undefined>;
}

export class AskedAhead<Target, Response> {
  readonly #now: () => number;
  readonly #settled: (runId: string, outcome: AheadOutcome) => void;
  #asking: Asking<Target, Response> | undefined;

  constructor(options: {
    readonly now: () => number;
    readonly settled: (runId: string, outcome: AheadOutcome) => void;
  }) {
    this.#now = options.now;
    this.#settled = options.settled;
  }

  begin(
    runId: string,
    ask: (signal: AbortSignal) => Promise<AheadAnswer<Target, Response> | undefined>,
  ): void {
    this.drop();
    const stop = new AbortController();
    const answer = ask(stop.signal).catch(() => undefined);
    this.#asking = { runId, askedAt: this.#now(), stop, answer };
  }

  has(runId: string): boolean {
    return this.#asking?.runId === runId;
  }

  drop(): void {
    const asking = this.#asking;
    if (!asking) return;
    this.#asking = undefined;
    asking.stop.abort();
    this.#settled(asking.runId, { outcome: "dropped" });
  }

  async take(
    runId: string,
    wanted: RoundRequest,
  ): Promise<
    (AheadAnswer<Target, Response> & { readonly askedMsAgo: number; leave(): void }) | undefined
  > {
    const asking = this.#asking;
    if (asking?.runId !== runId) return undefined;
    this.#asking = undefined;
    const answer = await asking.answer;
    if (!answer) return undefined;
    const part = firstDifference(answer.request, wanted);
    if (part) {
      asking.stop.abort();
      this.#settled(runId, { outcome: "different", part });
      return undefined;
    }
    const askedMsAgo = Math.max(0, this.#now() - asking.askedAt);
    this.#settled(runId, { outcome: "adopted", askedMsAgo });
    return { ...answer, askedMsAgo, leave: () => asking.stop.abort() };
  }
}
