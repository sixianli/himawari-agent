import {
  parseSubmissionDecision,
  SUBMISSION_QUESTION_NAME,
  SUBMISSION_VERDICTS,
  type SubmissionAnswer,
  type SubmissionCheckPort,
  SubmissionDecisionFailure,
  type WebSubmission,
} from "@himawari-agent/application";
import { SUBMISSION_QUESTION } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import {
  DECISION_REQUEST_MAXIMUM_BYTES,
  type DecisionGatewayOptions,
  postDecision,
} from "./decision-gateway.js";

const wireBytes = (text: string) => Buffer.byteLength(JSON.stringify(text), "utf8") - 2;

function startThatFits(text: string, maximumBytes: number): string {
  if (wireBytes(text) <= maximumBytes) return text;
  let remaining = maximumBytes;
  let kept = "";
  for (const character of text) {
    remaining -= wireBytes(character);
    if (remaining < 0) break;
    kept += character;
  }
  return kept;
}

export function submissionRequestBody(model: string, submission: WebSubmission): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact = (text: string) => redactForExternalText(text, options).text;
  const content = redact(submission.body);
  const head = {
    method: submission.method,
    url: redact(submission.url),
    contentType: submission.contentType,
    readable: submission.bodyIsText,
  };
  const request = (body: string, onlyStart: boolean) =>
    JSON.stringify({
      model,
      questions: [
        {
          type: "choice",
          name: SUBMISSION_QUESTION_NAME,
          instructions: SUBMISSION_QUESTION.text,
          choices: SUBMISSION_VERDICTS.map((value) => ({ value })),
        },
      ],
      input: [
        {
          role: "user",
          content: [{ type: "input_json", data: { ...head, onlyStart, body } }],
        },
      ],
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  const room = DECISION_REQUEST_MAXIMUM_BYTES - Buffer.byteLength(request("", false), "utf8");
  if (room < 0) throw new SubmissionDecisionFailure("SUBMISSION_INPUT_TOO_LARGE");
  const kept = startThatFits(content, room);
  return request(kept, submission.bodyTruncated || kept.length < content.length);
}

export class SubmissionDecision implements SubmissionCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(submission: WebSubmission, signal: AbortSignal): Promise<SubmissionAnswer> {
    const body = await postDecision(
      this.#options,
      submissionRequestBody(this.#options.model, submission),
      signal,
      (code) => new SubmissionDecisionFailure(`SUBMISSION_${code}`),
    );
    return parseSubmissionDecision(body, this.#options.model);
  }
}
