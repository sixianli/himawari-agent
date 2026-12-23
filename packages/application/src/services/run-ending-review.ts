import type { RunId } from "@himawari-agent/domain";
import {
  RUN_GAP_COULD_START,
  RUN_GAP_PROMISED,
  RUN_GAP_UNPROVEN,
  RUN_GAP_UNTRIED,
  RUN_GO_ON,
  RUN_GO_ON_NOTHING_TO_ADD,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { RuntimeRequest } from "../ports/intelligence.js";
import {
  RUN_ENDING_CHOICES,
  RUN_ENDING_GAPS,
  RUN_PROOF_CHOICES,
  type RunEndingAnswer,
  type RunEndingCheckPort,
  type RunEndingCheckRequest,
  type RunEndingChoice,
  type RunEndingGap,
  type RunEndingReview,
  type RunEndingReviewPort,
  type RunEndingStorePort,
  type RunEndingVerdict,
  type RunStopKind,
} from "../ports/run-endings.js";
import { isRecord, likelierChoice } from "./decision-answer.js";
import { joinedWords, type RunStep } from "./run-account.js";

export const RUN_ENDING_QUESTION_NAME = "ending";
export const RUN_PROOF_QUESTION_NAME = "proof";

const REMEMBERED_RUNS = 256;
const PROBABILITY_SLACK = 0.001;

export class RunEndingDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "RunEndingDecisionFailure";
  }
}

function invalidAnswer(): never {
  throw new RunEndingDecisionFailure("RUN_ENDING_ANSWER_INVALID");
}

function shareOfEach<Choice extends string>(
  answer: unknown,
  name: string,
  choices: readonly Choice[],
): Record<Choice, number> {
  if (!isRecord(answer) || answer["type"] !== "choice" || answer["name"] !== name) invalidAnswer();
  if (!(choices as readonly unknown[]).includes(answer["choice"])) invalidAnswer();
  const given = answer["probabilities"];
  const pairs: readonly (readonly [unknown, unknown])[] = Array.isArray(given)
    ? given.map((option) =>
        isRecord(option) ? [option["value"], option["probability"]] : invalidAnswer(),
      )
    : isRecord(given)
      ? Object.entries(given)
      : invalidAnswer();
  const shares = new Map(pairs);
  if (shares.size !== pairs.length || shares.size !== choices.length) invalidAnswer();
  let total = 0;
  const read = choices.map((choice) => {
    const share = shares.get(choice);
    if (typeof share !== "number" || !(share >= 0 && share <= 1)) invalidAnswer();
    total += share;
    return [choice, share] as const;
  });
  if (Math.abs(total - 1) > PROBABILITY_SLACK * choices.length) invalidAnswer();
  return Object.fromEntries(read) as Record<Choice, number>;
}

export function parseRunEndingDecision(body: unknown, model: string): RunEndingAnswer {
  if (!isRecord(body) || body["model"] !== model)
    throw new RunEndingDecisionFailure("RUN_ENDING_MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== 2)
    throw new RunEndingDecisionFailure("RUN_ENDING_ANSWER_COUNT");
  return Object.freeze({
    ending: Object.freeze(shareOfEach(answers[0], RUN_ENDING_QUESTION_NAME, RUN_ENDING_CHOICES)),
    proof: Object.freeze(
      likelierChoice(answers[1], RUN_PROOF_QUESTION_NAME, RUN_PROOF_CHOICES, invalidAnswer),
    ),
  });
}

export interface RunEndingCheckSettings {
  readonly minConfidence: number;
  readonly timeoutMs: number;
}

export type RunEndingContext = Pick<RunEndingCheckRequest, "before" | "ask" | "waiting"> & {
  readonly earlierSteps: readonly RunStep[];
};

export interface RunEndingReviewerDependencies {
  readonly settings: RunEndingCheckSettings;
  readonly check: RunEndingCheckPort;
  readonly context: (request: RuntimeRequest) => Promise<RunEndingContext | undefined>;
  readonly store: RunEndingStorePort;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
}

const GAP_WORDS: Readonly<Record<RunEndingGap, string>> = {
  untried: RUN_GAP_UNTRIED.text,
  unproven: RUN_GAP_UNPROVEN.text,
  could_start: RUN_GAP_COULD_START.text,
  promised: RUN_GAP_PROMISED.text,
};

export function goOnPrompt(gap: RunEndingGap): string {
  return renderPrompt(RUN_GO_ON, { gap: GAP_WORDS[gap] });
}

interface JudgedEnding {
  readonly ending: Exclude<RunStopKind, "unchecked">;
  readonly confidence: number;
}

function isGap(ending: RunStopKind): ending is RunEndingGap {
  return (RUN_ENDING_GAPS as readonly RunStopKind[]).includes(ending);
}

function meaningOf(
  choice: RunEndingChoice,
  { steps, waiting }: { readonly steps: readonly RunStep[]; readonly waiting: number },
): Exclude<RunStopKind, "unchecked"> {
  switch (choice) {
    case "delivered":
      return steps.length > 0 ? "done" : "chat";
    case "needs_user":
      return "needs_owner";
    case "waiting":
      return waiting > 0 ? "waiting" : "promised";
    case "cannot":
      return steps.length > 0 ? "cannot" : "untried";
    case "stopped_short":
      return "untried";
    case "asked_back":
      return "could_start";
    case "promised_later":
      return "promised";
  }
}

export function judgeRunEnding(
  answer: RunEndingAnswer,
  facts: { readonly steps: readonly RunStep[]; readonly waiting: number },
): JudgedEnding {
  const read = RUN_ENDING_CHOICES.map((choice) => ({
    ending: meaningOf(choice, facts),
    share: answer.ending[choice],
  }));
  const total = (gap: boolean) =>
    read.reduce((sum, { ending, share }) => sum + (isGap(ending) === gap ? share : 0), 0);
  const short = total(true);
  const settled = total(false);
  const unproven = answer.proof.choice === "untested" ? answer.proof.confidence : 0;
  if (short <= settled && unproven > 0) return { ending: "unproven", confidence: unproven };
  const [likeliest] = read
    .filter(({ ending }) => isGap(ending) === short > settled)
    .toSorted((left, right) => right.share - left.share);
  if (!likeliest) return invalidAnswer();
  return {
    ending: likeliest.ending,
    confidence: Math.round(Math.max(short, settled) * 1000),
  };
}

function sameStep(step: RunStep): string {
  return JSON.stringify([step.name, step.arguments ?? null]);
}

function madeNewStep(steps: readonly RunStep[], stepsAtNote: number): boolean {
  const known = new Map<string, boolean>();
  return steps.some((step, index) => {
    const key = sameStep(step);
    const worked = step.outcome === "succeeded";
    const fresh = index >= stepsAtNote && (!known.has(key) || (worked && !known.get(key)));
    known.set(key, worked || known.get(key) === true);
    return fresh;
  });
}

function nothingToAdd(words: string): boolean {
  return words.replace(/[\s\p{P}]/gu, "") === RUN_GO_ON_NOTHING_TO_ADD;
}

function failureCode(error: unknown, timedOut: boolean): string {
  if (timedOut) return "RUN_ENDING_TIMED_OUT";
  return error instanceof RunEndingDecisionFailure ||
    (error instanceof Error && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message))
    ? error.message
    : "RUN_ENDING_CHECK_FAILED";
}

const STOP: RunEndingVerdict = Object.freeze({ goOn: null, showReply: false });

export class RunEndingReviewer implements RunEndingReviewPort {
  readonly #dependencies: RunEndingReviewerDependencies;
  readonly #gaps = new Map<RunId, JudgedEnding>();

  constructor(dependencies: RunEndingReviewerDependencies) {
    this.#dependencies = dependencies;
  }

  async review(input: RunEndingReview): Promise<RunEndingVerdict> {
    try {
      return await this.#review(input);
    } catch (error) {
      this.#dependencies.onFailure(error);
      return STOP;
    }
  }

  async #review(input: RunEndingReview): Promise<RunEndingVerdict> {
    const context = await this.#dependencies.context(input.request);
    if (!context) return STOP;
    const { before, ask, waiting, earlierSteps } = context;
    const { stepsAtNote, unshownReply, steps } = input;
    const facts = { steps: [...earlierSteps, ...steps], waiting: waiting.length };
    const broughtNothing =
      unshownReply === null
        ? stepsAtNote !== null && !madeNewStep(steps, stepsAtNote)
        : nothingToAdd(unshownReply);
    const earlier = this.#gaps.get(input.request.runId);
    if (broughtNothing && earlier) {
      await this.#record(input, facts.waiting, earlier, false);
      return STOP;
    }
    if (broughtNothing) return STOP;
    const signal = AbortSignal.timeout(this.#dependencies.settings.timeoutMs);
    let judged: JudgedEnding;
    try {
      judged = judgeRunEnding(
        await this.#dependencies.check.check(
          {
            before,
            ask,
            waiting,
            reply: joinedWords(
              [input.reply, unshownReply ?? ""].flatMap((text) =>
                text ? [{ timestamp: null, text }] : [],
              ),
            ),
            steps: facts.steps.map(({ name, outcome }) => ({ tool: name, outcome })),
            tools: input.tools,
          },
          signal,
        ),
        facts,
      );
    } catch (error) {
      await this.#record(input, facts.waiting, failureCode(error, signal.aborted), false);
      return STOP;
    }
    if (!isGap(judged.ending)) {
      this.#gaps.delete(input.request.runId);
      await this.#record(input, facts.waiting, judged, false);
      return { goOn: null, showReply: true };
    }
    const goOn =
      unshownReply === null && judged.confidence >= this.#dependencies.settings.minConfidence;
    this.#remember(input.request.runId, judged);
    await this.#record(input, facts.waiting, judged, goOn);
    return goOn ? { goOn: goOnPrompt(judged.ending) } : STOP;
  }

  #remember(runId: RunId, judged: JudgedEnding): void {
    this.#gaps.delete(runId);
    this.#gaps.set(runId, judged);
    if (this.#gaps.size <= REMEMBERED_RUNS) return;
    const oldest = this.#gaps.keys().next().value;
    if (oldest !== undefined) this.#gaps.delete(oldest);
  }

  async #record(
    { request, steps }: RunEndingReview,
    waiting: number,
    judged: JudgedEnding | string,
    wentOn: boolean,
  ): Promise<void> {
    const count = (outcome: RunStep["outcome"]) =>
      steps.filter((step) => step.outcome === outcome).length;
    const unchecked = typeof judged === "string";
    try {
      await this.#dependencies.store.recordEnding({
        ownerId: request.ownerId,
        agentId: request.agentId,
        runId: request.runId,
        ending: unchecked ? "unchecked" : judged.ending,
        confidence: unchecked ? null : judged.confidence,
        stepsSucceeded: count("succeeded"),
        stepsFailed: count("failed"),
        waiting,
        wentOn,
        uncheckedReason: unchecked ? judged : null,
        recordedAt: this.#dependencies.now(),
      });
    } catch (error) {
      this.#dependencies.onFailure(error);
    }
  }
}
