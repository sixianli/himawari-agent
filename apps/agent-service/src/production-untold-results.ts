import {
  joinedWords,
  type RunAccount,
  type RunExecutionSource,
  type RunExecutionSourcePort,
  type RunStep,
  type RunStepWithResult,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  renderPrompt,
  UNTOLD_RESULTS_EARLIER_STEPS,
  UNTOLD_RESULTS_EVENT,
  UNTOLD_RESULTS_STEP,
} from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

type RunId = RuntimeRequest["runId"];

export const UNTOLD_RESULTS_EVENT_KIND = "untold_results";

const LISTED_STEPS = 30;
const ARGUMENT_CHARACTERS = 800;
const SAID_CHARACTERS = 6_000;
const ASKED_CHARACTERS = 6_000;
const NOTHING = "（没有）";
const OUTCOMES: Readonly<Record<RunStep["outcome"], string>> = {
  succeeded: "做成了",
  failed: "没做成",
  unfinished: "没做完就停了",
};

type BrokenRunAccount = Pick<RunAccount, "untold" | "said" | "stepsWithResults">;

function stepText(step: RunStepWithResult, number: number): string {
  return renderPrompt(UNTOLD_RESULTS_STEP, {
    number: String(number),
    tool: step.name,
    outcome: OUTCOMES[step.outcome],
    arguments: (JSON.stringify(step.arguments) ?? NOTHING).slice(0, ARGUMENT_CHARACTERS),
    result: step.result || NOTHING,
  });
}

export function untoldResultsText(
  asked: readonly string[],
  account: Pick<BrokenRunAccount, "said" | "stepsWithResults">,
): string {
  const steps = account.stepsWithResults;
  const earlier = Math.max(0, steps.length - LISTED_STEPS);
  return renderPrompt(UNTOLD_RESULTS_EVENT, {
    asked: asked.join("\n\n").slice(-ASKED_CHARACTERS) || NOTHING,
    said: joinedWords(account.said).slice(-SAID_CHARACTERS) || NOTHING,
    steps: [
      ...(earlier > 0
        ? [renderPrompt(UNTOLD_RESULTS_EARLIER_STEPS, { count: String(earlier) })]
        : []),
      ...steps.slice(earlier).map((step, index) => stepText(step, earlier + index + 1)),
    ].join("\n\n"),
  });
}

export interface ProductionUntoldResultsOptions {
  readonly runs: RunExecutionSourcePort;
  readonly account: (runId: RunId) => Promise<BrokenRunAccount>;
  readonly asked: (run: RunExecutionSource) => Promise<readonly string[]>;
  readonly onFailure: (runId: RunId, error: unknown) => void;
}

interface UntoldResultsTarget {
  readonly inbox: Pick<ProductionInbox, "submit">;
  readonly mainThread: { read(): Promise<string | undefined> };
}

export class ProductionUntoldResults {
  readonly #options: ProductionUntoldResultsOptions;
  readonly #beforeAttached = new Set<RunId>();
  #target: UntoldResultsTarget | undefined;

  constructor(options: ProductionUntoldResultsOptions) {
    this.#options = options;
  }

  registerSources(registry: InboxSourceRegistry): void {
    registry.register({
      kind: UNTOLD_RESULTS_EVENT_KIND,
      describe: "你刚才替用户办的事出错停了，有结果还没告诉用户",
      priority: 1,
      externalContent: false,
      fromOwner: false,
      verbatim: true,
    });
  }

  async attach(target: UntoldResultsTarget): Promise<void> {
    this.#target = target;
    const waiting = [...this.#beforeAttached];
    this.#beforeAttached.clear();
    for (const runId of waiting) await this.failed(runId);
  }

  async failed(runId: RunId): Promise<void> {
    const target = this.#target;
    if (!target) {
      this.#beforeAttached.add(runId);
      return;
    }
    try {
      const run = await this.#options.runs.read(runId);
      if (
        run?.sourceType !== "user_message" ||
        run.threadId === null ||
        run.threadId !== (await target.mainThread.read())
      )
        return;
      const account = await this.#options.account(runId);
      if (!account.untold) return;
      const sent = await target.inbox.submit({
        sourceKind: UNTOLD_RESULTS_EVENT_KIND,
        sourceRef: runId,
        sourceVersion: "1",
        summary: untoldResultsText(await this.#options.asked(run), account),
        externalContent: false,
        threadId: null,
      });
      if (!sent.accepted) throw new Error(`UNTOLD_RESULTS_SUBMIT_FAILED:${sent.reason}`);
    } catch (error) {
      this.#options.onFailure(runId, error);
    }
  }
}
