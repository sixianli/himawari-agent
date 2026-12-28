import { RECALL_USE_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";

const RECALL_USE_CHOICES = ["used", "not_used"] as const;
const SAID_CHARACTERS = 4_000;
const REPLY_CHARACTERS = 12_000;
const PASSAGE_CHARACTERS = 2_000;

export interface RecallUseRequest {
  readonly said: string;
  readonly reply: string;
  readonly passages: readonly string[];
}

function opening(text: string, maximum: number): string {
  return [...text].slice(0, maximum).join("");
}

export class RecallUseJudgment {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async usedIn(request: RecallUseRequest, signal?: AbortSignal): Promise<readonly boolean[]> {
    const items = request.passages.map((passage, index) => ({
      id: `t${index + 1}`,
      以前的对话: opening(passage, PASSAGE_CHARACTERS),
    }));
    if (items.length === 0) return [];
    const answers = await this.#judge.judgeEach(
      {
        kind: "recallUse",
        instructions: RECALL_USE_QUESTION.text,
        choices: RECALL_USE_CHOICES,
        data: {
          said: opening(request.said, SAID_CHARACTERS),
          reply: opening(request.reply, REPLY_CHARACTERS),
          items,
        },
        ids: items.map(({ id }) => id),
      },
      signal,
    );
    return items.map(({ id }) => answers.get(id)?.choice === "used");
  }
}
