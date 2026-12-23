import {
  parseRunEndingDecision,
  RUN_ENDING_CHOICES,
  RUN_ENDING_QUESTION_NAME,
  RUN_PROOF_CHOICES,
  RUN_PROOF_QUESTION_NAME,
  type RunEndingAnswer,
  type RunEndingCheckPort,
  type RunEndingCheckRequest,
  RunEndingDecisionFailure,
} from "@himawari-agent/application";
import { RUN_ENDING_QUESTION, RUN_PROOF_QUESTION } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import {
  DECISION_REQUEST_MAXIMUM_BYTES,
  type DecisionGatewayOptions,
  postDecision,
} from "./decision-gateway.js";

const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");

function latestThatFit<Item>(
  items: readonly Item[],
  fits: (kept: readonly Item[]) => boolean,
): readonly Item[] {
  let start = 0;
  while (start < items.length && !fits(items.slice(start))) start += 1;
  return items.slice(start);
}

export function runEndingRequestBody(model: string, request: RunEndingCheckRequest): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact = (text: string) => redactForExternalText(text, options).text;
  const data: RunEndingCheckRequest = {
    before: request.before.map(({ from, text }) => ({ from, text: redact(text) })),
    ask: request.ask.map(redact),
    reply: redact(request.reply),
    steps: request.steps.map(({ tool, outcome }) => ({ tool, outcome })),
    tools: request.tools,
    waiting: request.waiting.map(({ kind, title }) => ({ kind, title: redact(title) })),
  };
  const body = (input: RunEndingCheckRequest) =>
    JSON.stringify({
      model,
      questions: [
        {
          type: "choice",
          name: RUN_ENDING_QUESTION_NAME,
          instructions: RUN_ENDING_QUESTION.text,
          choices: RUN_ENDING_CHOICES.map((value) => ({ value })),
        },
        {
          type: "choice",
          name: RUN_PROOF_QUESTION_NAME,
          instructions: RUN_PROOF_QUESTION.text,
          choices: RUN_PROOF_CHOICES.map((value) => ({ value })),
        },
      ],
      input: [{ role: "user", content: [{ type: "input_json", data: input }] }],
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  const fits = (input: RunEndingCheckRequest) =>
    bytesOf(body(input)) <= DECISION_REQUEST_MAXIMUM_BYTES;
  const steps = latestThatFit(data.steps, (kept) => fits({ ...data, before: [], steps: kept }));
  const before = latestThatFit(data.before, (kept) => fits({ ...data, before: kept, steps }));
  const kept = { ...data, before, steps };
  if (!fits(kept)) throw new RunEndingDecisionFailure("RUN_ENDING_INPUT_TOO_LARGE");
  return body(kept);
}

export class RunEndingDecision implements RunEndingCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(request: RunEndingCheckRequest, signal: AbortSignal): Promise<RunEndingAnswer> {
    const body = await postDecision(
      this.#options,
      runEndingRequestBody(this.#options.model, request),
      signal,
      (code) => new RunEndingDecisionFailure(`RUN_ENDING_${code}`),
    );
    return parseRunEndingDecision(body, this.#options.model);
  }
}
