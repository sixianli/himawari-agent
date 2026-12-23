import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  FetchFunction,
  Model,
  StreamOptions,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import {
  EGRESS_PLACEHOLDER_LEGEND,
  type ModelEgress,
  type ModelEgressContext,
  ModelEgressRefusedError,
  type PictureGlance,
  PictureGlanceFailure,
  type PictureGlancePort,
  type PictureGlanceRequest,
} from "@himawari-agent/application/runtime-port";
import {
  PICTURE_ASKED,
  PICTURE_BEFORE,
  PICTURE_KNOWN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { AI_GATEWAY_BASE_URL } from "./configured-model-binding.js";
import { observeGatewayFetch } from "./gateway-observation.js";
import { pricedCostMicros, thinkingOff } from "./pi-model-transport.js";
import type { PiModelBinding } from "./pi-runtime-adapter.js";

const PICTURE_CONTEXT_WINDOW = 128_000;

interface MeteredFetch {
  readonly fetch: FetchFunction;
  readonly costMicros: (usage: AssistantMessage["usage"]) => Promise<number | undefined>;
}

export interface PictureModel {
  readonly unlock: () => Promise<string>;
  readonly metered: (fetch: FetchFunction) => MeteredFetch;
  readonly stream: (context: Context, options: StreamOptions) => AssistantMessageEventStream;
}

export function gatewayPictureModel(options: {
  readonly model: string;
  readonly apiKey: () => Promise<string>;
  readonly baseUrl?: string;
}): PictureModel {
  const model: Model<"openai-completions"> = {
    id: options.model,
    name: options.model,
    api: "openai-completions",
    provider: "vercel-ai-gateway",
    baseUrl: options.baseUrl ?? AI_GATEWAY_BASE_URL,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: PICTURE_CONTEXT_WINDOW,
    maxTokens: PICTURE_CONTEXT_WINDOW,
    compat: { maxTokensField: "max_tokens", supportsUsageInStreaming: true },
  };
  return {
    unlock: options.apiKey,
    metered: (fetch) => {
      const observed = observeGatewayFetch(fetch, options.model, 0);
      return {
        fetch: observed.fetch,
        costMicros: async () => {
          const seen = await observed.result();
          return seen.status === "verified" ? seen.billing.costMicros : undefined;
        },
      };
    },
    stream: (context, streamOptions) =>
      openAICompletionsApi().stream(model, normalizeContext(context), {
        ...streamOptions,
        onPayload: (payload: unknown) => ({
          ...(payload as Record<string, unknown>),
          reasoning: { enabled: false },
          providerOptions: { gateway: { zeroDataRetention: true } },
        }),
      }),
  };
}

export function boundPictureModel(binding: PiModelBinding): PictureModel {
  const { model, modelRuntime, resolveSecret } = binding;
  if (!resolveSecret) throw new Error("PICTURE_MODEL_SECRET_REQUIRED");
  return {
    unlock: resolveSecret,
    metered: (fetch) => ({
      fetch,
      costMicros: async (usage) => pricedCostMicros(usage, binding.admissionCost?.pricing),
    }),
    stream: (context, streamOptions) =>
      modelRuntime.stream(model, context, {
        ...streamOptions,
        ...thinkingOff(model.api),
      }) as AssistantMessageEventStream,
  };
}

export interface PiPictureGlanceOptions {
  readonly egress: ModelEgress;
  readonly egressContext?: ModelEgressContext;
  readonly model: PictureModel;
  readonly prompt: string;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly fetch?: FetchFunction;
}

function askedText({ asked, before, known }: PictureGlanceRequest): string {
  const said = before
    .flatMap(({ owner, reply }) => [`用户：${owner}`, ...(reply === null ? [] : [`你：${reply}`])])
    .join("\n");
  return renderPrompt(PICTURE_ASKED, {
    before: said === "" ? "" : renderPrompt(PICTURE_BEFORE, { lines: said }),
    known: known.length === 0 ? "" : renderPrompt(PICTURE_KNOWN, { lines: known.join("\n") }),
    asked,
  });
}

function wordsOf(message: AssistantMessage): string {
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();
}

export class PiPictureGlance implements PictureGlancePort {
  readonly #options: PiPictureGlanceOptions;

  constructor(options: PiPictureGlanceOptions) {
    this.#options = options;
  }

  async look(request: PictureGlanceRequest, signal: AbortSignal): Promise<PictureGlance> {
    if (request.pictures.length === 0) throw new PictureGlanceFailure("NO_PICTURE");
    const { egress, egressContext, model, prompt, maxOutputTokens, timeoutMs } = this.#options;
    const tooLate = AbortSignal.timeout(timeoutMs);
    const exchange = egress.exchange(egressContext);
    const metered = model.metered(exchange.wrapFetch(this.#options.fetch ?? globalThis.fetch));
    let status = 0;
    let refused = false;
    const fetch: FetchFunction = async (input, init) => {
      try {
        const response = await metered.fetch(input, init);
        status = response.status;
        return response;
      } catch (error) {
        if (error instanceof ModelEgressRefusedError) refused = true;
        throw error;
      }
    };
    const fault = () => {
      if (signal.aborted) return new PictureGlanceFailure("CANCELLED");
      if (tooLate.aborted) return new PictureGlanceFailure("TIMED_OUT");
      if (refused) return new PictureGlanceFailure("REFUSED_TO_SEND");
      if (status >= 300) return new PictureGlanceFailure("HTTP", status);
      return new PictureGlanceFailure("BROKEN");
    };
    let message: AssistantMessage;
    try {
      message = await model
        .stream(
          {
            systemPrompt: `${prompt}\n\n${EGRESS_PLACEHOLDER_LEGEND}`,
            messages: [
              {
                role: "user",
                timestamp: Date.now(),
                content: [
                  ...request.pictures.map(({ bytes, mimeType }) => ({
                    type: "image" as const,
                    mimeType,
                    data: Buffer.from(bytes).toString("base64"),
                  })),
                  { type: "text" as const, text: askedText(request) },
                ],
              },
            ],
          },
          {
            apiKey: await model.unlock(),
            fetch,
            maxTokens: maxOutputTokens,
            maxRetries: 0,
            timeoutMs,
            signal: AbortSignal.any([signal, tooLate]),
          },
        )
        .result();
    } catch {
      throw fault();
    }
    if (message.stopReason === "error" || message.stopReason === "aborted") throw fault();
    const text = exchange.restore(wordsOf(message));
    if (text === "") throw new PictureGlanceFailure("EMPTY");
    const costMicros = await metered.costMicros(message.usage);
    if (costMicros === undefined) throw new PictureGlanceFailure("COST_UNKNOWN");
    return Object.freeze({
      text,
      cut: message.stopReason === "length",
      costMicros,
      inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
      outputTokens: message.usage.output,
    });
  }
}
