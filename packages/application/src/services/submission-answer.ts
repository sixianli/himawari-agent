import { SUBMISSION_VERDICTS, type SubmissionAnswer } from "../ports/submission-check.js";
import { isRecord, likelierChoice } from "./decision-answer.js";

export const SUBMISSION_QUESTION_NAME = "submission";

export class SubmissionDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "SubmissionDecisionFailure";
  }
}

function invalidAnswer(): never {
  throw new SubmissionDecisionFailure("SUBMISSION_ANSWER_INVALID");
}

export function parseSubmissionDecision(body: unknown, model: string): SubmissionAnswer {
  if (!isRecord(body) || body["model"] !== model)
    throw new SubmissionDecisionFailure("SUBMISSION_MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== 1)
    throw new SubmissionDecisionFailure("SUBMISSION_ANSWER_COUNT");
  const { choice, confidence } = likelierChoice(
    answers[0],
    SUBMISSION_QUESTION_NAME,
    SUBMISSION_VERDICTS,
    invalidAnswer,
  );
  return Object.freeze({ verdict: choice, confidence });
}

export function submissionLeavesNothing(
  answer: SubmissionAnswer,
  minimumConfidence: number,
): boolean {
  return answer.verdict === "nothing" && answer.confidence >= minimumConfidence;
}
