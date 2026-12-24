import type { ClassifierContext, FetchFunction } from "@earendil-works/pi-ai";
import { classify } from "@earendil-works/pi-ai/api/typesafe-system-one";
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
  type ModelEgress,
  type ModelEgressContext,
  ModelEgressRefusedError,
  parseJudgment,
} from "@himawari-agent/application/runtime-port";
import { JUDGMENT_ONE_OF_SEVERAL, renderPrompt } from "@himawari-agent/prompt-catalog";
import type { ModelResponse, PiClassifierBindingPort } from "./pi-runtime-adapter.js";
import { observeProviderResponses } from "./provider-response-observation.js";

const RETRIES = 1;
const ONLY_QUESTION = "judgment";

export interface JudgmentUsage {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface PiJudgeOptions {
  readonly models: PiClassifierBindingPort;
  readonly egress: ModelEgress;
  readonly egressContext?: ModelEgressContext;
  readonly judgments: JudgmentsConfiguration;
  readonly fetch?: FetchFunction;
  readonly onResponse?: (response: ModelResponse) => void;
  readonly onUsage?: (usage: JudgmentUsage) => void;
  readonly onOutcome?: (kind: JudgmentKind, failure: JudgmentFailure | null) => void;
}

type Answers<Choice extends string> = ReadonlyMap<string, JudgmentAnswer<Choice>>;
type ClassifierAnswers = Awaited<ReturnType<typeof classify>>["answers"];

export class PiJudge implements JudgmentPort {
  readonly #options: PiJudgeOptions;

  constructor(options: PiJudgeOptions) {
    this.#options = options;
  }

  settings(kind: JudgmentKind): JudgmentSettings | undefined {
    return this.#options.judgments[kind];
  }

  async judge<Choice extends string>(
    question: JudgmentQuestion<Choice>,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<Choice>> {
    const answers = await this.#answered(
      question,
      new Map([[ONLY_QUESTION, question.instructions]]),
      signal,
    );
    return answers.get(ONLY_QUESTION) as JudgmentAnswer<Choice>;
  }

  judgeEach<Choice extends string>(
    question: JudgmentOfEach<Choice>,
    signal?: AbortSignal,
  ): Promise<Answers<Choice>> {
    return this.#answered(
      question,
      new Map(
        question.ids.map((id) => [
          id,
          `${question.instructions}\n\n${renderPrompt(JUDGMENT_ONE_OF_SEVERAL, { id })}`,
        ]),
      ),
      signal,
    );
  }

  async #answered<Choice extends string>(
    { kind, choices, data }: JudgmentQuestion<Choice>,
    questions: ReadonlyMap<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<Answers<Choice>> {
    const settings = this.settings(kind);
    if (settings === undefined) throw new JudgmentFailure("NOT_CONFIGURED");
    const { onOutcome } = this.#options;
    const criteria = Object.fromEntries(choices.map((choice) => [choice, ""]));
    try {
      const answers = await this.#ask(
        data,
        Object.fromEntries(
          [...questions].map(([id, instructions]) => [
            id,
            {
              type: "choice",
              instructions: `${instructions}\n\n${EGRESS_PLACEHOLDER_LEGEND}`,
              criteria,
            },
          ]),
        ),
        settings,
        signal,
      );
      const read = new Map(
        [...questions.keys()].map((id) => [id, parseJudgment(answers[id], choices)]),
      );
      onOutcome?.(kind, null);
      return read;
    } catch (error) {
      const failure = error instanceof JudgmentFailure ? error : new JudgmentFailure("UNREACHABLE");
      if (failure.code !== "CANCELLED") onOutcome?.(kind, failure);
      throw failure;
    }
  }

  async #ask(
    data: JudgmentQuestion["data"],
    questions: ClassifierContext["questions"],
    { modelRef, timeoutMs }: JudgmentSettings,
    signal: AbortSignal | undefined,
  ): Promise<ClassifierAnswers> {
    const { models, egress, egressContext, onResponse, onUsage } = this.#options;
    const tooLate = AbortSignal.timeout(timeoutMs);
    let status = 0;
    let notSent = false;
    const failed = (): JudgmentFailure => {
      const because = (code: JudgmentFailureCode) => new JudgmentFailure(code);
      if (signal?.aborted) return because("CANCELLED");
      if (tooLate.aborted) return because("TIMED_OUT");
      if (notSent) return because("NOT_SENT");
      if (status >= 300) return new JudgmentFailure("REFUSED", status);
      if (status > 0) return because("ANSWER_INVALID");
      return because("UNREACHABLE");
    };
    const exchange = egress.exchange(egressContext);
    const guarded = observeProviderResponses(
      exchange.wrapFetch<FetchFunction>(this.#options.fetch ?? globalThis.fetch),
      onResponse && ((response) => onResponse({ ...response, modelRef })),
    );
    const { model, resolveSecret } = await models.resolveClassifier(modelRef).catch((): never => {
      throw new JudgmentFailure("MODEL_MISSING");
    });
    const state = await exchange.maskedFields(data, "owner_message").catch((): never => {
      throw new JudgmentFailure("NOT_SENT");
    });
    const { answers, stopReason, usage } = await classify(
      model,
      { state: JSON.parse(JSON.stringify(state)), questions },
      {
        apiKey: await resolveSecret(),
        fetch: async (input, init) => {
          status = 0;
          try {
            const response = await guarded(input, init);
            status = response.status;
            return response;
          } catch (error) {
            if (error instanceof ModelEgressRefusedError) notSent = true;
            throw error;
          }
        },
        maxRetries: RETRIES,
        maxRetryDelayMs: timeoutMs,
        signal: signal === undefined ? tooLate : AbortSignal.any([signal, tooLate]),
      },
    );
    if (usage)
      onUsage?.({
        provider: model.provider,
        model: model.id,
        inputTokens: usage.input,
        outputTokens: usage.output,
        cacheReadTokens: usage.cacheRead,
        cacheWriteTokens: usage.cacheWrite,
      });
    if (stopReason !== "stop") throw failed();
    return answers;
  }
}
