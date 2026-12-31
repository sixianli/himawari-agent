import {
  RUN_CLAIM_QUESTION,
  RUN_ENDING_QUESTION,
  RUN_PROOF_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  RUN_CLAIM_CHOICES,
  RUN_ENDING_CHOICES,
  RUN_PROOF_CHOICES,
  type RunEndingAnswer,
  type RunEndingCheckPort,
  type RunEndingCheckRequest,
} from "../ports/run-endings.js";
import {
  assertJudgmentDataFits,
  JUDGMENT_DATA_MAXIMUM_BYTES,
  judgmentDataBytes,
} from "./judgment-data.js";

function latestThatFit<Item>(
  items: readonly Item[],
  data: (kept: readonly Item[]) => unknown,
): readonly Item[] {
  let start = 0;
  while (
    start < items.length &&
    judgmentDataBytes(data(items.slice(start))) > JUDGMENT_DATA_MAXIMUM_BYTES
  )
    start += 1;
  return items.slice(start);
}

export class RunEndingJudgment implements RunEndingCheckPort {
  readonly #judge: Pick<JudgmentPort, "judge">;

  constructor(judge: Pick<JudgmentPort, "judge">) {
    this.#judge = judge;
  }

  async check(request: RunEndingCheckRequest): Promise<RunEndingAnswer> {
    const steps = latestThatFit(request.steps, (kept) => ({ ...request, before: [], steps: kept }));
    const before = latestThatFit(request.before, (kept) => ({ ...request, before: kept, steps }));
    const { ask, reply, tools, waiting } = request;
    const data = { before, ask, reply, steps, tools, waiting };
    assertJudgmentDataFits(data);
    const [ending, proof, claim] = await Promise.all([
      this.#judge.judge({
        kind: "runEnding",
        instructions: RUN_ENDING_QUESTION.text,
        choices: RUN_ENDING_CHOICES,
        data,
      }),
      this.#judge.judge({
        kind: "runProof",
        instructions: RUN_PROOF_QUESTION.text,
        choices: RUN_PROOF_CHOICES,
        data: { reply, steps },
      }),
      this.#judge.judge({
        kind: "runProof",
        instructions: RUN_CLAIM_QUESTION.text,
        choices: RUN_CLAIM_CHOICES,
        data: { before, ask, reply, steps, waiting },
      }),
    ]);
    return Object.freeze({ ending, proof, claim });
  }
}
