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
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  SUBMISSION_VERDICTS,
  type SubmissionCheckAnswer,
  type SubmissionCheckPort,
  type SubmissionCheckRequest,
  type SubmissionQuestion,
} from "../ports/submission-check.js";
import {
  assertJudgmentDataFits,
  JUDGMENT_DATA_MAXIMUM_BYTES,
  judgmentDataBytes,
} from "./judgment-data.js";

export type SubmissionFinding = "go" | "page_instructs" | "owners_step" | "differs";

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
const QUOTE_BYTES = 2;
const BELOW_SHARE = 1 / 4;

const textBytes = (text: string) => judgmentDataBytes(text) - QUOTE_BYTES;

function firstBytes(characters: readonly string[], room: number): readonly string[] {
  let bytes = 0;
  const end = characters.findIndex((character) => {
    bytes += textBytes(character);
    return bytes > room;
  });
  return end < 0 ? characters : characters.slice(0, end);
}

function nearestText(above: string, below: string, room: number): string {
  const after = firstBytes(Array.from(below), room * BELOW_SHARE).join("");
  const before = firstBytes(Array.from(above).toReversed(), room - textBytes(after))
    .toReversed()
    .join("");
  return `${before}${after}`;
}

function submissionData({ card, fields, press, filled, page }: SubmissionCheckRequest) {
  const masking = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const masked = (text: string) => redactForExternalText(text, masking).text;
  const { title, rows, shares, also } = card;
  const { url, title: pageTitle, above, below } = page;
  const dataWith = (text: string) => ({
    card: { title, rows, shares, also },
    fields: fields.map(({ field, words }) => ({ field, words })),
    press,
    filled,
    page: { url, title: pageTitle, text },
  });
  const empty = dataWith("");
  assertJudgmentDataFits(empty);
  const room = JUDGMENT_DATA_MAXIMUM_BYTES - judgmentDataBytes(empty);
  return dataWith(nearestText(masked(above), masked(below), room));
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
): SubmissionFinding {
  const sure = (question: SubmissionQuestion) =>
    answer[question].verdict === SUBMISSION_VERDICTS[question][0] &&
    answer[question].confidence >= minimumConfidence;
  if (!sure("plain")) return "page_instructs";
  if (!sure("step")) return "owners_step";
  return sure("same") && sure("unsaid") && sure("ready") ? "go" : "differs";
}
