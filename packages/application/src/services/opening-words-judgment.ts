import { OPENING_WORDS_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";

const OPENING_CHOICES = ["only_doing", "keep"] as const;
const OPENING_CHARACTERS = 200;

export async function openingHasExpired(
  judge: Pick<JudgmentPort, "judge">,
  opening: string,
  minimumConfidence: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (opening.length > OPENING_CHARACTERS) return false;
  const { choice, confidence } = await judge.judge(
    {
      kind: "openingWords",
      instructions: OPENING_WORDS_QUESTION.text,
      choices: OPENING_CHOICES,
      data: { opening },
    },
    signal,
  );
  return choice === "only_doing" && confidence >= minimumConfidence;
}
