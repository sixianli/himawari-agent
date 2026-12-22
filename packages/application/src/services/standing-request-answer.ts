import { YES_NO_CHOICES, yesPermilleOf } from "./yes-no-answer.js";

export const STANDING_REQUEST_QUESTION_NAME = "standing_request";
export const STANDING_REQUEST_CHOICES = YES_NO_CHOICES;

export class StandingRequestDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "StandingRequestDecisionFailure";
  }
}

export function parseStandingRequestDecision(body: unknown, model: string): number {
  return yesPermilleOf(
    body,
    { model, questionName: STANDING_REQUEST_QUESTION_NAME },
    (reason) => new StandingRequestDecisionFailure(`STANDING_REQUEST_${reason}`),
  );
}
