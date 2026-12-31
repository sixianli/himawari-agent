import { SAID_WHILE_WORKING_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const SAID_CHARACTERS = 2_000;
const BEFORE_CHARACTERS = 600;
const BEFORE_MESSAGES = 4;
const ASKED_CHARACTERS = 800;
const STEP_CHARACTERS = 200;
const STEPS = 5;
const SEPARATE = "separate";
const STILL = "still_";

export interface WorkInHand {
  readonly id: string;
  readonly asked: string;
  readonly steps: readonly string[];
}

export interface SaidWhileWorking {
  readonly before: readonly { readonly who: "user" | "himawari"; readonly text: string }[];
  readonly said: string;
  readonly jobs: readonly WorkInHand[];
}

export async function askWhichJobIsMeant(
  judge: Pick<JudgmentPort, "judge">,
  { before, said, jobs }: SaidWhileWorking,
  signal?: AbortSignal,
): Promise<JudgmentAnswer> {
  const data = {
    before: before
      .slice(-BEFORE_MESSAGES)
      .map(({ who, text }) => ({ who, text: text.slice(-BEFORE_CHARACTERS) })),
    said: said.slice(0, SAID_CHARACTERS),
    jobs: jobs.map(({ id, asked, steps }) => ({
      id,
      asked: asked.slice(0, ASKED_CHARACTERS),
      steps: steps.slice(-STEPS).map((step) => step.slice(0, STEP_CHARACTERS)),
    })),
  };
  assertJudgmentDataFits(data);
  return judge.judge(
    {
      kind: "saidWhileWorking",
      instructions: SAID_WHILE_WORKING_QUESTION.text,
      choices: [...jobs.flatMap(({ id }) => [id, `${STILL}${id}`]), SEPARATE],
      data,
    },
    signal,
  );
}

export function jobThatIsMeant(
  { choice, confidence }: JudgmentAnswer,
  minimumConfidence: number,
): string | null {
  return choice !== SEPARATE && !choice.startsWith(STILL) && confidence >= minimumConfidence
    ? choice
    : null;
}

export function jobThatIsUrged(
  { choice, confidence }: JudgmentAnswer,
  minimumConfidence: number,
): string | null {
  return choice.startsWith(STILL) && confidence >= minimumConfidence
    ? choice.slice(STILL.length)
    : null;
}
