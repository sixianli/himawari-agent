import { SENT_AWAY_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const SAID_CHARACTERS = 600;
const BEFORE_CHARACTERS = 300;
const BEFORE_MESSAGES = 4;
const LEAVES = "leaves";
const STAYS = "stays";

export interface SaidInCall {
  readonly before: readonly { readonly who: "user" | "himawari"; readonly text: string }[];
  readonly said: string;
}

export async function askWhetherSentAway(
  judge: Pick<JudgmentPort, "judge">,
  { before, said }: SaidInCall,
  signal?: AbortSignal,
): Promise<JudgmentAnswer> {
  const data = {
    before: before
      .slice(-BEFORE_MESSAGES)
      .map(({ who, text }) => ({ who, text: text.slice(-BEFORE_CHARACTERS) })),
    said: said.slice(0, SAID_CHARACTERS),
  };
  assertJudgmentDataFits(data);
  return judge.judge(
    {
      kind: "sentAway",
      instructions: SENT_AWAY_QUESTION.text,
      choices: [LEAVES, STAYS],
      data,
    },
    signal,
  );
}

export function isSentAway(
  { choice, confidence }: JudgmentAnswer,
  minimumConfidence: number,
): boolean {
  return choice === LEAVES && confidence >= minimumConfidence;
}
