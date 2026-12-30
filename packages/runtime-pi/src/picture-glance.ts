import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  FetchFunction,
  StreamOptions,
} from "@earendil-works/pi-ai";
import {
  EGRESS_PLACEHOLDER_LEGEND,
  type ModelEgress,
  type ModelEgressContext,
  ModelEgressRefusedError,
  type PictureGlance,
  PictureGlanceFailure,
  type PictureGlancePort,
  type PictureGlanceRequest,
  type PictureGlanceWritten,
} from "@himawari-agent/application/runtime-port";
import {
  PICTURE_ASKED,
  PICTURE_BEFORE,
  PICTURE_KNOWN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentUsage } from "./pi-judge.js";
import { askedOnce, leastThinkingWithin, pricedCostMicros } from "./pi-model-transport.js";
import type { PiModelBinding } from "./pi-runtime-adapter.js";
import {
  answeredPricing,
  observeAnsweringModel,
  observeProviderResponses,
  type ProviderResponse,
} from "./provider-response-observation.js";

export interface PictureModel {
  readonly provider: string;
  readonly id: string;
  readonly unlock: () => Promise<string>;
  readonly costMicros: (
    usage: AssistantMessage["usage"],
    answeredBy: string | undefined,
  ) => number | undefined;
  readonly stream: (context: Context, options: StreamOptions) => AssistantMessageEventStream;
}

export function boundPictureModel(binding: PiModelBinding): PictureModel {
  const { model, modelRuntime, resolveSecret } = binding;
  if (!resolveSecret) throw new Error("PICTURE_MODEL_SECRET_REQUIRED");
  return {
    provider: model.provider,
    id: model.id,
    unlock: resolveSecret,
    costMicros: (usage, answeredBy) =>
      pricedCostMicros(
        usage,
        answeredPricing(binding, answeredBy) ?? binding.admissionCost?.pricing,
      ),
    stream: (context, streamOptions) =>
      modelRuntime.stream(askedOnce(model), context, {
        ...streamOptions,
        ...leastThinkingWithin(model, streamOptions.maxTokens ?? model.maxTokens),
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
  readonly onResponse?: (response: ProviderResponse) => void;
  readonly onUsage?: (usage: JudgmentUsage) => void;
}

function askedText({ asked, before, known }: PictureGlanceRequest): string {
  const said = before
    .flatMap(({ owner, reply }) => [
      ...(owner === null ? [] : [`用户：${owner}`]),
      ...(reply === null ? [] : [`你：${reply}`]),
    ])
    .join("\n");
  return renderPrompt(PICTURE_ASKED, {
    before: said === "" ? "" : renderPrompt(PICTURE_BEFORE, { lines: said }),
    known: known.length === 0 ? "" : renderPrompt(PICTURE_KNOWN, { lines: known.join("\n") }),
    asked,
  });
}

function writtenIn(request: PictureGlanceRequest | PictureGlanceWritten) {
  const lead = "lead" in request ? [{ type: "text" as const, text: request.lead }] : [];
  const tail = "tail" in request ? request.tail : askedText(request);
  return { lead, tail: { type: "text" as const, text: tail } };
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

  async look(
    request: PictureGlanceRequest | PictureGlanceWritten,
    signal: AbortSignal,
  ): Promise<PictureGlance> {
    if (request.pictures.length === 0) throw new PictureGlanceFailure("NO_PICTURE");
    const { lead, tail } = writtenIn(request);
    const { egress, egressContext, model, prompt, maxOutputTokens, timeoutMs } = this.#options;
    const { onResponse, onUsage } = this.#options;
    const tooLate = AbortSignal.timeout(timeoutMs);
    const exchange = egress.exchange(egressContext);
    const answering = observeAnsweringModel(this.#options.fetch ?? globalThis.fetch);
    const sent: FetchFunction = exchange.wrapFetch(answering.fetch);
    const guarded = observeProviderResponses(sent, onResponse);
    let status = 0;
    let refused = false;
    const fetch: FetchFunction = async (input, init) => {
      try {
        const response = await guarded(input, init);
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
                  ...lead,
                  ...request.pictures.map(({ bytes, mimeType }) => ({
                    type: "image" as const,
                    mimeType,
                    data: Buffer.from(bytes).toString("base64"),
                  })),
                  tail,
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
    const { usage } = message;
    if (usage.totalTokens > 0)
      onUsage?.({
        provider: model.provider,
        model: model.id,
        inputTokens: usage.input,
        outputTokens: usage.output,
        cacheReadTokens: usage.cacheRead,
        cacheWriteTokens: usage.cacheWrite,
      });
    if (message.stopReason === "error" || message.stopReason === "aborted") throw fault();
    const text = exchange.restore(wordsOf(message));
    if (text === "") throw new PictureGlanceFailure("EMPTY");
    const costMicros = model.costMicros(usage, answering.answeredBy());
    if (costMicros === undefined) throw new PictureGlanceFailure("COST_UNKNOWN");
    return Object.freeze({
      text,
      cut: message.stopReason === "length",
      costMicros,
      inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
      outputTokens: usage.output,
    });
  }
}
