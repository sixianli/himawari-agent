import {
  OPENING_WORDS_COVERED_QUESTION,
  OPENING_WORDS_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";

const OPENING_CHOICES = ["only_doing", "keep"] as const;
const COVERED_CHOICES = ["covered", "keep"] as const;
const OPENING_CHARACTERS = 200;
const ANSWER_CHARACTERS = 6000;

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

export async function answerCoversOpening(
  judge: Pick<JudgmentPort, "judge">,
  said: string,
  answer: string,
  minimumConfidence: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (said.length > OPENING_CHARACTERS || answer.length > ANSWER_CHARACTERS) return false;
  const { choice, confidence } = await judge.judge(
    {
      kind: "openingWords",
      instructions: OPENING_WORDS_COVERED_QUESTION.text,
      choices: COVERED_CHOICES,
      data: { said, answer },
    },
    signal,
  );
  return choice === "covered" && confidence >= minimumConfidence;
}
