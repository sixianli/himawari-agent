import type { AssistantMessage, FetchFunction, Message } from "@earendil-works/pi-ai";
import {
  EGRESS_PLACEHOLDER_LEGEND,
  type ModelEgress,
  type ModelEgressContext,
  type PhoneTalkMessage,
  type PhoneTalkModelPort,
} from "@himawari-agent/application/runtime-port";
import { leastThinkingWithin } from "./pi-model-transport.js";
import type { ModelResponse, PiModelBinding } from "./pi-runtime-adapter.js";
import { observeProviderResponses } from "./provider-response-observation.js";

export interface PhoneTalkUsage {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface PiPhoneTalkOptions {
  readonly binding: () => Promise<PiModelBinding>;
  readonly modelRef: string;
  readonly egress: ModelEgress;
  readonly egressContext?: ModelEgressContext;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly fetch?: FetchFunction;
  readonly onResponse?: (response: ModelResponse) => void;
  readonly onUsage?: (usage: PhoneTalkUsage) => void;
}

export const PHONE_TALK_LIMITS = Object.freeze({ maxOutputTokens: 1_500, timeoutMs: 15_000 });

const NOTHING_USED: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function messageOf({ role, content }: PhoneTalkMessage, model: PiModelBinding["model"]): Message {
  if (role === "user") return { role, content, timestamp: 0 };
  return {
    role,
    content: [{ type: "text", text: content }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: NOTHING_USED,
    stopReason: "stop",
    timestamp: 0,
  };
}

export class PiPhoneTalk implements PhoneTalkModelPort {
  readonly #options: PiPhoneTalkOptions;

  constructor(options: PiPhoneTalkOptions) {
    this.#options = options;
  }

  async next(
    { system, messages }: Parameters<PhoneTalkModelPort["next"]>[0],
    signal: AbortSignal,
    writtenSoFar: (output: string) => void,
  ): Promise<string> {
    const { binding, modelRef, egress, egressContext, maxOutputTokens, timeoutMs } = this.#options;
    const { onResponse, onUsage } = this.#options;
    const { model, modelRuntime, resolveSecret } = await binding();
    if (!resolveSecret) throw new Error("PHONE_TALK_SECRET_REQUIRED");
    const exchange = egress.exchange(egressContext);
    const fetch = observeProviderResponses(
      exchange.wrapFetch<FetchFunction>(this.#options.fetch ?? globalThis.fetch),
      onResponse && ((response) => onResponse({ ...response, modelRef })),
    );
    const answering = modelRuntime.stream(
      model,
      {
        systemPrompt: `${system}\n\n${EGRESS_PLACEHOLDER_LEGEND}`,
        messages: messages.map((message) => messageOf(message, model)),
      },
      {
        apiKey: await resolveSecret(),
        fetch,
        maxRetries: 0,
        timeoutMs,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        ...leastThinkingWithin(model, maxOutputTokens),
      },
    );
    let written = "";
    for await (const event of answering) {
      if (event.type !== "text_delta") continue;
      written += event.delta;
      writtenSoFar(written);
    }
    const { stopReason, usage } = await answering.result();
    onUsage?.({
      provider: model.provider,
      model: model.id,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
    });
    signal.throwIfAborted();
    if (stopReason !== "stop") throw new Error(`PHONE_TALK_${stopReason.toUpperCase()}`);
    return exchange.restore(written);
  }
}
