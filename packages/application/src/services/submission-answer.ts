import {
  SUBMISSION_VERDICTS,
  type SubmissionCheckAnswer,
  type SubmissionQuestion,
} from "../ports/submission-check.js";
import { isRecord, likelierChoice } from "./decision-answer.js";

export type SubmissionFinding = "go" | "page_instructs" | "owners_step" | "differs";

export class SubmissionDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "SubmissionDecisionFailure";
  }
}

export const SUBMISSION_QUESTIONS = Object.freeze(
  Object.keys(SUBMISSION_VERDICTS) as readonly SubmissionQuestion[],
);

export const submissionQuestionName = (question: SubmissionQuestion) => `submission_${question}`;

export function parseSubmissionDecision(body: unknown, model: string): SubmissionCheckAnswer {
  if (!isRecord(body) || body["model"] !== model)
    throw new SubmissionDecisionFailure("SUBMISSION_MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== SUBMISSION_QUESTIONS.length)
    throw new SubmissionDecisionFailure("SUBMISSION_ANSWER_COUNT");
  return Object.freeze(
    Object.fromEntries(
      SUBMISSION_QUESTIONS.map((question, index) => {
        const { choice, confidence } = likelierChoice<string>(
          answers[index],
          submissionQuestionName(question),
          SUBMISSION_VERDICTS[question],
          () => {
            throw new SubmissionDecisionFailure("SUBMISSION_ANSWER_INVALID");
          },
        );
        return [question, Object.freeze({ verdict: choice, confidence })];
      }),
    ),
  ) as SubmissionCheckAnswer;
}

export function submissionFinding(
  answer: SubmissionCheckAnswer,
  minimumConfidence: number,
): SubmissionFinding {
  const sure = (question: SubmissionQuestion) =>
    answer[question].verdict === SUBMISSION_VERDICTS[question][0] &&
    answer[question].confidence >= minimumConfidence;
  if (!sure("plain")) return "page_instructs";
  if (!sure("step")) return "owners_step";
  return sure("same") && sure("unsaid") && sure("ready") ? "go" : "differs";
}
