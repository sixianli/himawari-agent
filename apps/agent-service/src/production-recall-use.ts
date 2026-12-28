import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ClockPort, RecallUseJudgment } from "@himawari-agent/application";
import type { AnsweredWithRecall } from "./production-recall-citations.js";

export const RECALL_USE_SCHEMA = "himawari-recall-use.v1";

export interface RecallUseRecord {
  readonly schema: typeof RECALL_USE_SCHEMA;
  readonly at: string;
  readonly runId: string;
  readonly passages: readonly { readonly cited: boolean; readonly used: boolean | null }[];
}

export const recallUseFile = (stateRoot: string) =>
  path.join(stateRoot, "evals", "recall-use.jsonl");

export interface ProductionRecallUseOptions {
  readonly judgment: Pick<RecallUseJudgment, "usedIn">;
  readonly readText: (payloadRef: string) => Promise<string | undefined>;
  readonly stateRoot: string;
  readonly clock: ClockPort;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionRecallUse {
  readonly #options: ProductionRecallUseOptions;
  readonly #closing = new AbortController();
  #working: Promise<void> = Promise.resolve();

  constructor(options: ProductionRecallUseOptions) {
    this.#options = options;
  }

  answered(round: AnsweredWithRecall): void {
    if (round.passages.length === 0 || this.#closing.signal.aborted) return;
    this.#working = this.#working
      .then(() => this.#measure(round))
      .catch((error: unknown) => this.#options.onFailure(error));
  }

  async settled(): Promise<void> {
    await this.#working;
  }

  async close(): Promise<void> {
    this.#closing.abort();
    await this.settled();
  }

  async #used(round: AnsweredWithRecall): Promise<readonly boolean[] | undefined> {
    const said =
      "text" in round.said ? round.said.text : await this.#options.readText(round.said.payloadRef);
    if (said === undefined) return undefined;
    return this.#options.judgment.usedIn(
      { said, reply: round.reply, passages: round.passages.map(({ text }) => text) },
      this.#closing.signal,
    );
  }

  async #measure(round: AnsweredWithRecall): Promise<void> {
    const { stateRoot, clock, onFailure } = this.#options;
    const used = await this.#used(round).catch((error: unknown) => {
      onFailure(error);
      return undefined;
    });
    const record: RecallUseRecord = {
      schema: RECALL_USE_SCHEMA,
      at: clock.now(),
      runId: round.runId,
      passages: round.passages.map(({ cited }, index) => ({
        cited,
        used: used?.[index] ?? null,
      })),
    };
    const file = recallUseFile(stateRoot);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await appendFile(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }
}
