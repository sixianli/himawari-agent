import type { RunId } from "@himawari-agent/domain";
import {
  RUN_DO_WHAT_WAS_SAID,
  RUN_GAP_COULD_START,
  RUN_GAP_PROMISED,
  RUN_GAP_UNPROVEN,
  RUN_GAP_UNTRIED,
  RUN_GO_ON,
  RUN_HELD_STEP_DROPPED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { RuntimeRequest } from "../ports/intelligence.js";
import {
  RUN_ENDING_CHOICES,
  RUN_ENDING_GAPS,
  type RunEndingAnswer,
  type RunEndingCheckPort,
  type RunEndingCheckRequest,
  type RunEndingChoice,
  type RunEndingGap,
  type RunEndingKind,
  type RunEndingRecord,
  type RunEndingReview,
  type RunEndingReviewPort,
  type RunEndingStorePort,
  type RunEndingVerdict,
} from "../ports/run-endings.js";
import { joinedWords, type RunStep } from "./run-account.js";

const REMEMBERED_RUNS = 256;

export interface RunEndingCheckSettings {
  readonly endingMinConfidence: number;
  readonly proofMinConfidence: number;
}

export type RunEndingContext = Pick<RunEndingCheckRequest, "before" | "ask" | "waiting"> & {
  readonly earlierSteps: readonly RunStep[];
  readonly spokenInCall?: true;
};

interface EndingFacts {
  readonly steps: readonly RunStep[];
  readonly waiting: number;
  readonly spokenInCall?: boolean;
}

export interface RunEndingReviewerDependencies {
  readonly settings: RunEndingCheckSettings & { readonly goOn: boolean };
  readonly check: RunEndingCheckPort;
  readonly context: (request: RuntimeRequest) => Promise<RunEndingContext | undefined>;
  readonly store: RunEndingStorePort;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
}

const GAP_WORDS: Readonly<Record<Exclude<RunEndingGap, "only_said">, string>> = {
  untried: RUN_GAP_UNTRIED.text,
  unproven: RUN_GAP_UNPROVEN.text,
  could_start: RUN_GAP_COULD_START.text,
  promised: RUN_GAP_PROMISED.text,
};

export function goOnPrompt(gap: RunEndingGap): string {
  return gap === "only_said"
    ? RUN_DO_WHAT_WAS_SAID.text
    : renderPrompt(RUN_GO_ON, { gap: GAP_WORDS[gap] });
}

export interface JudgedEnding {
  readonly ending: Exclude<RunEndingKind, "unchecked">;
  readonly confidence: number;
}

function isGap(ending: RunEndingKind): ending is RunEndingGap {
  return (RUN_ENDING_GAPS as readonly RunEndingKind[]).includes(ending);
}

const PUSHES_PAST_THE_OWNER: ReadonlySet<RunEndingKind> = new Set(["untried", "could_start"]);

function actionOf({ name, arguments: given }: RunStep): string {
  const action = (given as { readonly action?: unknown } | null | undefined)?.action;
  return JSON.stringify([name, action ?? null]);
}

function isLeftToOwner(steps: readonly RunStep[]): boolean {
  const last = new Map(steps.map((step) => [actionOf(step), step.leftToOwner === true]));
  return [...last.values()].includes(true);
}

function meaningOf(
  choice: RunEndingChoice,
  facts: EndingFacts,
): Exclude<RunEndingKind, "unchecked"> {
  const meaning = meaningOnItsOwn(choice, facts);
  return PUSHES_PAST_THE_OWNER.has(meaning) && isLeftToOwner(facts.steps) ? "needs_owner" : meaning;
}

function meaningOnItsOwn(
  choice: RunEndingChoice,
  { steps, waiting, spokenInCall }: EndingFacts,
): Exclude<RunEndingKind, "unchecked"> {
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
      return spokenInCall ? "needs_owner" : "could_start";
    case "promised_later":
      return "promised";
  }
}

function chanceOfGap({ chances }: RunEndingAnswer["ending"], facts: EndingFacts): number {
  return RUN_ENDING_CHOICES.filter((choice) => isGap(meaningOf(choice, facts))).reduce(
    (total, choice) => total + chances[choice],
    0,
  );
}

export function judgeRunEnding(
  { ending, proof, claim }: RunEndingAnswer,
  facts: EndingFacts,
): JudgedEnding {
  const meaning = meaningOf(ending.choice, facts);
  const confidence = isGap(meaning) ? chanceOfGap(ending, facts) : ending.confidence;
  if (claim.choice === "only_said" && (!isGap(meaning) || claim.confidence > confidence))
    return { ending: "only_said", confidence: claim.confidence };
  return !isGap(meaning) && proof.choice === "untested" && facts.steps.length > 0
    ? { ending: "unproven", confidence: proof.confidence }
    : { ending: meaning, confidence };
}

export function sureOfGap(
  { ending, confidence }: JudgedEnding,
  { endingMinConfidence, proofMinConfidence }: RunEndingCheckSettings,
): boolean {
  return (
    isGap(ending) &&
    confidence >=
      (ending === "unproven" || ending === "only_said" ? proofMinConfidence : endingMinConfidence)
  );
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

function failureCode(error: unknown): string {
  return error instanceof Error && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message)
    ? error.message
    : "RUN_ENDING_CHECK_FAILED";
}

const STAYED = Object.freeze({ wouldGoOn: false, wentOn: false });

const SAID_WITHOUT_ASKING: JudgedEnding = Object.freeze({ ending: "promised", confidence: 1000 });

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
    if (input.heldStepDropped && input.stepsAtNote === null && input.unshownReply === null)
      return this.#askAgain(input);
    const context = await this.#dependencies.context(input.request);
    if (!context) return STOP;
    const { before, ask, waiting, earlierSteps, spokenInCall } = context;
    const { stepsAtNote, unshownReply, steps } = input;
    const facts = {
      steps: [...earlierSteps, ...steps],
      waiting: waiting.length,
      spokenInCall: spokenInCall === true,
    };
    const broughtNothing =
      unshownReply === null
        ? stepsAtNote !== null && !madeNewStep(steps, stepsAtNote)
        : unshownReply.trim() === "";
    const earlier = this.#gaps.get(input.request.runId);
    if (broughtNothing && earlier) {
      await this.#record(input, facts.waiting, earlier);
      return STOP;
    }
    if (broughtNothing || (input.skipped === true && input.reply.trim() === "")) return STOP;
    let judged: JudgedEnding;
    try {
      judged = judgeRunEnding(
        await this.#dependencies.check.check({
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
        }),
        facts,
      );
    } catch (error) {
      await this.#record(input, facts.waiting, failureCode(error));
      return STOP;
    }
    if (!isGap(judged.ending)) {
      this.#gaps.delete(input.request.runId);
      await this.#record(input, facts.waiting, judged);
      return { goOn: null, showReply: true };
    }
    const { settings } = this.#dependencies;
    const wouldGoOn = unshownReply === null && sureOfGap(judged, settings);
    const goOn = wouldGoOn && settings.goOn;
    this.#remember(input.request.runId, judged);
    await this.#record(input, facts.waiting, judged, { wouldGoOn, wentOn: goOn });
    return goOn ? { goOn: goOnPrompt(judged.ending) } : STOP;
  }

  async #askAgain(input: RunEndingReview): Promise<RunEndingVerdict> {
    const { goOn } = this.#dependencies.settings;
    this.#remember(input.request.runId, SAID_WITHOUT_ASKING);
    await this.#record(input, 0, SAID_WITHOUT_ASKING, { wouldGoOn: true, wentOn: goOn });
    return goOn ? { goOn: RUN_HELD_STEP_DROPPED.text } : STOP;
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
    { wouldGoOn, wentOn }: Pick<RunEndingRecord, "wouldGoOn" | "wentOn"> = STAYED,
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
        wouldGoOn,
        wentOn,
        uncheckedReason: unchecked ? judged : null,
        recordedAt: this.#dependencies.now(),
      });
    } catch (error) {
      this.#dependencies.onFailure(error);
    }
  }
}
