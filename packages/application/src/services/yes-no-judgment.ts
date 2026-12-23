import {
  type JudgmentAnswer,
  JudgmentFailure,
  type JudgmentKind,
  type JudgmentPort,
  type JudgmentSettings,
} from "../ports/judgment.js";
import type { StandingRequestConfirmation } from "../ports/standing-request.js";

export const YES_NO_CHOICES = Object.freeze(["yes", "no"] as const);

export type YesNoAnswer = JudgmentAnswer<(typeof YES_NO_CHOICES)[number]>;

export function saysYes(
  { choice, confidence }: YesNoAnswer,
  { minConfidence }: Pick<JudgmentSettings, "minConfidence">,
): boolean {
  return choice === "yes" && confidence >= minConfidence;
}

function yesNoConfirmer<Question>(
  settings: Pick<JudgmentSettings, "minConfidence">,
  check: (question: Question) => Promise<YesNoAnswer>,
): (question: Question) => Promise<StandingRequestConfirmation> {
  return async (question) => {
    try {
      return saysYes(await check(question), settings) ? "confirmed" : "not_confirmed";
    } catch (error) {
      if (error instanceof JudgmentFailure) return "unanswered";
      throw error;
    }
  };
}

export function configuredConfirmer<Question>(
  judge: JudgmentPort | undefined,
  kind: JudgmentKind,
  check: (judge: JudgmentPort, question: Question) => Promise<YesNoAnswer>,
): ((question: Question) => Promise<StandingRequestConfirmation>) | undefined {
  const settings = judge?.settings(kind);
  return judge && settings
    ? yesNoConfirmer(settings, (question) => check(judge, question))
    : undefined;
}
