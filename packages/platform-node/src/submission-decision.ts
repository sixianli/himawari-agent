import {
  parseSubmissionDecision,
  SUBMISSION_QUESTIONS,
  SUBMISSION_VERDICTS,
  type SubmissionCheckAnswer,
  type SubmissionCheckPort,
  type SubmissionCheckRequest,
  SubmissionDecisionFailure,
  submissionQuestionName,
} from "@himawari-agent/application";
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
import {
  DECISION_REQUEST_MAXIMUM_BYTES,
  type DecisionGatewayOptions,
  postDecision,
} from "./decision-gateway.js";

const INSTRUCTIONS = Object.freeze({
  same: SUBMISSION_SAME_QUESTION.text,
  unsaid: SUBMISSION_UNSAID_QUESTION.text,
  ready: SUBMISSION_READY_QUESTION.text,
  step: SUBMISSION_STEP_QUESTION.text,
  plain: SUBMISSION_PLAIN_QUESTION.text,
});
const signingUp = (question: string) => `${SUBMISSION_SIGN_UP_NOTE.text}\n\n${question}`;
const SIGN_UP_INSTRUCTIONS = Object.freeze({
  same: signingUp(SUBMISSION_SAME_QUESTION.text),
  unsaid: signingUp(SUBMISSION_SIGN_UP_UNSAID_QUESTION.text),
  ready: signingUp(SUBMISSION_READY_QUESTION.text),
  step: signingUp(SUBMISSION_SIGN_UP_QUESTION.text),
  plain: SUBMISSION_PLAIN_QUESTION.text,
});
const BELOW_SHARE = 1 / 4;

const wireBytes = (text: string) => Buffer.byteLength(JSON.stringify(text), "utf8") - 2;

function firstBytes(characters: readonly string[], room: number): readonly string[] {
  let bytes = 0;
  const end = characters.findIndex((character) => {
    bytes += wireBytes(character);
    return bytes > room;
  });
  return end < 0 ? characters : characters.slice(0, end);
}

function nearestText(above: string, below: string, room: number) {
  const after = firstBytes(Array.from(below), room * BELOW_SHARE).join("");
  const before = firstBytes(Array.from(above).toReversed(), room - wireBytes(after))
    .toReversed()
    .join("");
  return { before, after };
}

export function submissionRequestBody(model: string, request: SubmissionCheckRequest): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact = (text: string) => redactForExternalText(text, options).text;
  const { card, page } = request;
  const instructions = request.signsUp ? SIGN_UP_INSTRUCTIONS : INSTRUCTIONS;
  const data = {
    card: {
      title: redact(card.title),
      rows: card.rows.map(({ label, value }) => ({ label: redact(label), value: redact(value) })),
      shares: card.shares.map(redact),
      also: card.also.map(redact),
    },
    fields: request.fields.map(({ field, words }) => ({
      field: redact(field),
      words: redact(words),
    })),
    press: request.press === null ? null : redact(request.press),
    filled: request.filled,
  };
  const body = (text: { readonly before: string; readonly after: string }) =>
    JSON.stringify({
      model,
      questions: SUBMISSION_QUESTIONS.map((question) => ({
        type: "choice",
        name: submissionQuestionName(question),
        instructions: instructions[question],
        choices: SUBMISSION_VERDICTS[question].map((value) => ({ value })),
      })),
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_json",
              data: {
                ...data,
                page: {
                  url: redact(page.url),
                  title: redact(page.title),
                  text: `${text.before}${text.after}`,
                },
              },
            },
          ],
        },
      ],
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  const room =
    DECISION_REQUEST_MAXIMUM_BYTES - Buffer.byteLength(body({ before: "", after: "" }), "utf8");
  if (room < 0) throw new SubmissionDecisionFailure("SUBMISSION_INPUT_TOO_LARGE");
  return body(nearestText(redact(page.above), redact(page.below), room));
}

export class SubmissionDecision implements SubmissionCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(
    request: SubmissionCheckRequest,
    signal: AbortSignal,
  ): Promise<SubmissionCheckAnswer> {
    const body = await postDecision(
      this.#options,
      submissionRequestBody(this.#options.model, request),
      signal,
      (code) => new SubmissionDecisionFailure(`SUBMISSION_${code}`),
    );
    return parseSubmissionDecision(body, this.#options.model);
  }
}
