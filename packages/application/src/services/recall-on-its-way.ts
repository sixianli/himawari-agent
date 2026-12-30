import type { RunId } from "@himawari-agent/domain";
import type { ProductContextBlock } from "../ports/context-projection.js";

const RUNS_KEPT = 200;

interface OnItsWay {
  readonly blocks: Promise<readonly ProductContextBlock[]>;
  arrived: boolean;
}

export class RecallOnItsWay {
  readonly #runs = new Map<RunId, OnItsWay>();

  expect(runId: RunId, blocks: Promise<readonly ProductContextBlock[]>): void {
    const entry: OnItsWay = { blocks, arrived: false };
    const settled = () => {
      entry.arrived = true;
    };
    blocks.then(settled, settled);
    this.#runs.delete(runId);
    this.#runs.set(runId, entry);
    const oldest = this.#runs.keys().next().value;
    if (this.#runs.size > RUNS_KEPT && oldest !== undefined) this.#runs.delete(oldest);
  }

  of(runId: RunId): Readonly<OnItsWay> | undefined {
    return this.#runs.get(runId);
  }
}
