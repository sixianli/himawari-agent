import { STANDING_REQUEST_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import type { StandingRequestQuestion } from "../ports/standing-request.js";
import { assertJudgmentDataFits } from "./judgment-data.js";
import { configuredConfirmer, YES_NO_CHOICES, type YesNoAnswer } from "./yes-no-judgment.js";

const OWNER_MESSAGE_CHARACTERS = 4_000;
const HIMAWARI_BEFORE_CHARACTERS = 2_000;

export async function judgeStandingRequest(
  judge: JudgmentPort,
  question: StandingRequestQuestion,
  signal?: AbortSignal,
): Promise<YesNoAnswer> {
  const data = {
    change: question.change,
    ownerMessage: question.ownerMessage.slice(0, OWNER_MESSAGE_CHARACTERS),
    quote: question.quote,
    himawariBefore: question.himawariBefore?.slice(-HIMAWARI_BEFORE_CHARACTERS) ?? null,
    rule: question.rule,
    existing: question.existing,
  };
  assertJudgmentDataFits(data);
  return judge.judge(
    {
      kind: "standingRequest",
      instructions: STANDING_REQUEST_QUESTION.text,
      choices: YES_NO_CHOICES,
      data,
    },
    signal,
  );
}

export const standingRequestConfirmer = (judge: JudgmentPort | undefined) =>
  configuredConfirmer(judge, "standingRequest", judgeStandingRequest);
