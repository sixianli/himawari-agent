import { MESSAGE_EFFORT_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import { MESSAGE_EFFORT_VERDICTS, type MessageEffortVerdict } from "../ports/message-effort.js";

export class MessageEffortJudgment {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  check(
    ownerWords: readonly string[],
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<MessageEffortVerdict>> {
    return this.#judge.judge(
      {
        kind: "messageEffort",
        instructions: MESSAGE_EFFORT_QUESTION.text,
        choices: MESSAGE_EFFORT_VERDICTS,
        data: { ownerWords },
      },
      signal,
    );
  }
}

export function messageNeedsMoreThought(
  { choice, confidence }: JudgmentAnswer<MessageEffortVerdict>,
  minimumConfidence: number,
): boolean {
  return choice === "hard" && confidence >= minimumConfidence;
}
