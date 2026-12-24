import type {
  RunAccount,
  RunExecutionSourcePort,
  RuntimeRequest,
} from "@himawari-agent/application";
import { UNTOLD_RESULTS_EVENT } from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

type RunId = RuntimeRequest["runId"];

export const UNTOLD_RESULTS_EVENT_KIND = "untold_results";

export interface ProductionUntoldResultsOptions {
  readonly runs: RunExecutionSourcePort;
  readonly account: (runId: RunId) => Promise<Pick<RunAccount, "untold">>;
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
        run.threadId !== (await target.mainThread.read()) ||
        !(await this.#options.account(runId)).untold
      )
        return;
      const sent = await target.inbox.submit({
        sourceKind: UNTOLD_RESULTS_EVENT_KIND,
        sourceRef: runId,
        sourceVersion: "1",
        summary: UNTOLD_RESULTS_EVENT.text,
        externalContent: false,
        threadId: null,
      });
      if (!sent.accepted) throw new Error(`UNTOLD_RESULTS_SUBMIT_FAILED:${sent.reason}`);
    } catch (error) {
      this.#options.onFailure(runId, error);
    }
  }
}
