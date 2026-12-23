import type {
  AssistantMessage,
  AssistantMessageEventStream,
  FetchFunction,
} from "@earendil-works/pi-ai";
import {
  EGRESS_PLACEHOLDER_LEGEND,
  type JudgmentAnswer,
  JudgmentFailure,
  type JudgmentFailureCode,
  type JudgmentKind,
  type JudgmentOfEach,
  type JudgmentPort,
  type JudgmentQuestion,
  type JudgmentSettings,
  type JudgmentsConfiguration,
  judgmentOfEachSchema,
  judgmentSchema,
  type ModelEgress,
  type ModelEgressContext,
  ModelEgressRefusedError,
  parseJudgment,
  parseJudgmentOfEach,
} from "@himawari-agent/application/runtime-port";
import {
  JUDGMENT_ANSWER,
  JUDGMENT_ANSWER_EACH,
  JUDGMENT_ANSWER_EACH_REASON_FIRST,
  JUDGMENT_ANSWER_REASON_FIRST,
} from "@himawari-agent/prompt-catalog";
import { leastThinking } from "./pi-model-transport.js";
import type { ModelResponse, PiModelBinding, PiModelBindingPort } from "./pi-runtime-adapter.js";
import { observeProviderResponses } from "./provider-response-observation.js";

const RETRIES = 1;
const CHOICE_TOKENS = 100;
const REASON_TOKENS = 900;
const EACH_REASON_TOKENS = 300;
const THINKING_TOKENS = 4_096;

export interface JudgmentUsage {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface PiJudgeOptions {
  readonly models: Pick<PiModelBindingPort, "resolve">;
  readonly egress: ModelEgress;
  readonly egressContext?: ModelEgressContext;
  readonly judgments: JudgmentsConfiguration;
  readonly fetch?: FetchFunction;
  readonly onResponse?: (response: ModelResponse) => void;
  readonly onUsage?: (usage: JudgmentUsage) => void;
  readonly onOutcome?: (kind: JudgmentKind, failure: JudgmentFailure | null) => void;
}

interface Asked {
  readonly kind: JudgmentKind;
  readonly instructions: string;
  readonly data: JudgmentQuestion["data"];
  readonly schema: Readonly<Record<string, unknown>>;
  readonly maxTokens: number;
}

type Payload = Readonly<Record<string, unknown>>;

function answerFormat(
  model: PiModelBinding["model"],
  { schema, maxTokens }: Pick<Asked, "schema" | "maxTokens">,
): Payload {
  const { api } = model;
  const least = leastThinking(model);
  const thinks = least["thinkingEnabled"] === true;
  const shape = (payload: Payload): Payload =>
    api === "anthropic-messages"
      ? {
          ...payload,
          output_config: {
            ...(payload["output_config"] as Payload | undefined),
            format: { type: "json_schema", schema },
          },
        }
      : {
          ...payload,
          response_format: {
            type: "json_schema",
            json_schema: { name: "judgment", strict: true, schema },
          },
        };
  const before = least["onPayload"] as ((payload: Payload) => Payload) | undefined;
  return {
    ...least,
    maxTokens: Math.min(maxTokens + (thinks ? THINKING_TOKENS : 0), model.maxTokens),
    onPayload: (payload: Payload) => shape(before === undefined ? payload : before(payload)),
  };
}

function wordsOf(message: AssistantMessage): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

export class PiJudge implements JudgmentPort {
  readonly #options: PiJudgeOptions;

  constructor(options: PiJudgeOptions) {
    this.#options = options;
  }

  settings(kind: JudgmentKind): JudgmentSettings | undefined {
    return this.#options.judgments[kind];
  }

  judge<Choice extends string>(
    { kind, instructions, choices, data }: JudgmentQuestion<Choice>,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<Choice>> {
    return this.#answered(
      kind,
      ({ reasonFirst }) => ({
        kind,
        instructions: `${instructions}\n\n${(reasonFirst ? JUDGMENT_ANSWER_REASON_FIRST : JUDGMENT_ANSWER).text}`,
        data,
        schema: judgmentSchema(choices, reasonFirst),
        maxTokens: CHOICE_TOKENS + (reasonFirst ? REASON_TOKENS : 0),
      }),
      (text) => parseJudgment(text, choices),
      signal,
    );
  }

  judgeEach<Choice extends string>(
    { kind, instructions, choices, data, ids }: JudgmentOfEach<Choice>,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, JudgmentAnswer<Choice>>> {
    return this.#answered(
      kind,
      ({ reasonFirst }) => ({
        kind,
        instructions: `${instructions}\n\n${(reasonFirst ? JUDGMENT_ANSWER_EACH_REASON_FIRST : JUDGMENT_ANSWER_EACH).text}`,
        data,
        schema: judgmentOfEachSchema(reasonFirst),
        maxTokens:
          CHOICE_TOKENS + ids.length * (CHOICE_TOKENS + (reasonFirst ? EACH_REASON_TOKENS : 0)),
      }),
      (text) => parseJudgmentOfEach(text, choices, ids),
      signal,
    );
  }

  async #answered<Answer>(
    kind: JudgmentKind,
    asked: (settings: JudgmentSettings) => Asked,
    parse: (text: string) => Answer,
    signal: AbortSignal | undefined,
  ): Promise<Answer> {
    const settings = this.settings(kind);
    if (settings === undefined) throw new JudgmentFailure("NOT_CONFIGURED");
    const { onOutcome } = this.#options;
    try {
      const answer = parse(await this.#ask(asked(settings), settings, signal));
      onOutcome?.(kind, null);
      return answer;
    } catch (error) {
      const failure = error instanceof JudgmentFailure ? error : new JudgmentFailure("UNREACHABLE");
      if (failure.code === "DECLINED") onOutcome?.(kind, null);
      else if (failure.code !== "CANCELLED") onOutcome?.(kind, failure);
      throw failure;
    }
  }

  async #ask(
    { instructions, data, schema, maxTokens }: Asked,
    { modelRef, timeoutMs }: JudgmentSettings,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const { models, egress, egressContext, onResponse, onUsage } = this.#options;
    const tooLate = AbortSignal.timeout(timeoutMs);
    const binding = await models.resolve(modelRef).catch((): PiModelBinding => {
      throw new JudgmentFailure("MODEL_MISSING");
    });
    const { model, modelRuntime, resolveSecret } = binding;
    if (resolveSecret === undefined) throw new JudgmentFailure("MODEL_MISSING");
    const exchange = egress.exchange(egressContext);
    const guarded = observeProviderResponses(
      exchange.wrapFetch<FetchFunction>(this.#options.fetch ?? globalThis.fetch),
      onResponse && ((response) => onResponse({ ...response, modelRef })),
    );
    const shown = await exchange.maskedFields(data, "owner_message").catch((): never => {
      throw new JudgmentFailure("NOT_SENT");
    });
    let status = 0;
    let notSent = false;
    const fetch: FetchFunction = async (input, init) => {
      status = 0;
      try {
        const response = await guarded(input, init);
        status = response.status;
        return response;
      } catch (error) {
        if (error instanceof ModelEgressRefusedError) notSent = true;
        throw error;
      }
    };
    const failed = (): JudgmentFailure => {
      const because = (code: JudgmentFailureCode) => new JudgmentFailure(code);
      if (signal?.aborted) return because("CANCELLED");
      if (tooLate.aborted) return because("TIMED_OUT");
      if (notSent) return because("NOT_SENT");
      if (status >= 300) return new JudgmentFailure("REFUSED", status);
      if (status > 0) return because("ANSWER_INVALID");
      return because("UNREACHABLE");
    };
    let message: AssistantMessage;
    try {
      message = await (
        modelRuntime.stream(
          model,
          {
            systemPrompt: `${instructions}\n\n${EGRESS_PLACEHOLDER_LEGEND}`,
            messages: [
              {
                role: "user",
                timestamp: Date.now(),
                content: [{ type: "text", text: JSON.stringify(shown) }],
              },
            ],
          },
          {
            ...answerFormat(model, { schema, maxTokens }),
            apiKey: await resolveSecret(),
            fetch,
            cacheRetention: "none",
            maxRetries: RETRIES,
            timeoutMs,
            signal: signal === undefined ? tooLate : AbortSignal.any([signal, tooLate]),
          },
        ) as AssistantMessageEventStream
      ).result();
    } catch {
      throw failed();
    }
    const { usage, stopReason } = message;
    const declined = message.rawStopReason === "refusal";
    if (!declined && (stopReason === "error" || stopReason === "aborted")) throw failed();
    onUsage?.({
      provider: model.provider,
      model: model.id,
      inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
    });
    if (declined) throw new JudgmentFailure("DECLINED");
    if (stopReason !== "stop") throw new JudgmentFailure("ANSWER_INVALID");
    return wordsOf(message);
  }
}
