import { STANDING_REQUEST_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import type {
  StandingRequestConfirmation,
  StandingRequestQuestion,
} from "../ports/standing-request.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const OWNER_MESSAGE_CHARACTERS = 4_000;
const HIMAWARI_BEFORE_CHARACTERS = 2_000;
const STANDING_REQUEST_CHOICES = Object.freeze(["yes", "no"] as const);

export type StandingRequestAnswer = JudgmentAnswer<(typeof STANDING_REQUEST_CHOICES)[number]>;

export async function askStandingRequest(
  judge: JudgmentPort,
  question: StandingRequestQuestion,
): Promise<StandingRequestAnswer> {
  const data = {
    change: question.change,
    ownerMessage: question.ownerMessage.slice(0, OWNER_MESSAGE_CHARACTERS),
    quote: question.quote,
    himawariBefore: question.himawariBefore?.slice(-HIMAWARI_BEFORE_CHARACTERS) ?? null,
    rule: question.rule,
    existing: question.existing,
  };
  assertJudgmentDataFits(data);
  return judge.judge({
    kind: "standingRequest",
    instructions: STANDING_REQUEST_QUESTION.text,
    choices: STANDING_REQUEST_CHOICES,
    data,
  });
}

export function standingRequestIsConfirmed(
  { choice, confidence }: StandingRequestAnswer,
  minimumConfidence: number,
): boolean {
  return choice === "yes" && confidence >= minimumConfidence;
}

export function standingRequestConfirmer(
  judge: JudgmentPort | undefined,
): ((question: StandingRequestQuestion) => Promise<StandingRequestConfirmation>) | undefined {
  const settings = judge?.settings("standingRequest");
  if (!judge || !settings) return undefined;
  return async (question) => {
    try {
      const answer = await askStandingRequest(judge, question);
      return standingRequestIsConfirmed(answer, settings.minConfidence)
        ? "confirmed"
        : "not_confirmed";
    } catch {
      return "unanswered";
    }
  };
}
