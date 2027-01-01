import {
  SUBMISSION_PLAIN_QUESTION,
  SUBMISSION_READY_QUESTION,
  SUBMISSION_SAME_QUESTION,
  SUBMISSION_SIGN_UP_NOTE,
  SUBMISSION_SIGN_UP_QUESTION,
  SUBMISSION_SIGN_UP_UNSAID_QUESTION,
  SUBMISSION_STEP_QUESTION,
  SUBMISSION_UNSAID_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  SUBMISSION_VERDICTS,
  type SubmissionCheckAnswer,
  type SubmissionCheckPort,
  type SubmissionCheckRequest,
  type SubmissionQuestion,
} from "../ports/submission-check.js";
import { dataWithNearestText } from "./nearest-text.js";

export type SubmissionFinding =
  | "go"
  | "page_instructs"
  | "owners_step"
  | "owner_finishes"
  | "differs";

const QUESTIONS = Object.keys(SUBMISSION_VERDICTS) as readonly SubmissionQuestion[];
const INSTRUCTIONS: Readonly<Record<SubmissionQuestion, string>> = Object.freeze({
  same: SUBMISSION_SAME_QUESTION.text,
  unsaid: SUBMISSION_UNSAID_QUESTION.text,
  ready: SUBMISSION_READY_QUESTION.text,
  step: SUBMISSION_STEP_QUESTION.text,
  plain: SUBMISSION_PLAIN_QUESTION.text,
});
const signingUp = (question: string) => `${SUBMISSION_SIGN_UP_NOTE.text}\n\n${question}`;
const SIGN_UP_INSTRUCTIONS: Readonly<Record<SubmissionQuestion, string>> = Object.freeze({
  same: signingUp(SUBMISSION_SAME_QUESTION.text),
  unsaid: signingUp(SUBMISSION_SIGN_UP_UNSAID_QUESTION.text),
  ready: signingUp(SUBMISSION_READY_QUESTION.text),
  step: signingUp(SUBMISSION_SIGN_UP_QUESTION.text),
  plain: SUBMISSION_PLAIN_QUESTION.text,
});

function submissionData({ card, fields, press, filled, page }: SubmissionCheckRequest) {
  const { title, rows, shares, also } = card;
  return dataWithNearestText(page, (text) => ({
    card: { title, rows, shares, also },
    fields: fields.map(({ field, words }) => ({ field, words })),
    press,
    filled,
    page: { url: page.url, title: page.title, text },
  }));
}

export class SubmissionJudgment implements SubmissionCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async check(
    request: SubmissionCheckRequest,
    signal?: AbortSignal,
  ): Promise<SubmissionCheckAnswer> {
    const data = submissionData(request);
    const instructions = request.signsUp ? SIGN_UP_INSTRUCTIONS : INSTRUCTIONS;
    const answers = await Promise.all(
      QUESTIONS.map(async (question) => {
        const { choice, confidence } = await this.#judge.judge<string>(
          {
            kind: "browserSubmission",
            instructions: instructions[question],
            choices: SUBMISSION_VERDICTS[question],
            data,
          },
          signal,
        );
        return [question, Object.freeze({ verdict: choice, confidence })];
      }),
    );
    return Object.freeze(Object.fromEntries(answers)) as SubmissionCheckAnswer;
  }
}

export function submissionFinding(
  answer: SubmissionCheckAnswer,
  minimumConfidence: number,
  signsUp = false,
): SubmissionFinding {
  const sure = (question: SubmissionQuestion) =>
    answer[question].verdict === SUBMISSION_VERDICTS[question][0] &&
    answer[question].confidence >= minimumConfidence;
  if (!sure("plain")) return "page_instructs";
  const told = sure("same") && sure("unsaid");
  if (!sure("step")) return signsUp && told ? "owner_finishes" : "owners_step";
  return told && sure("ready") ? "go" : "differs";
}
