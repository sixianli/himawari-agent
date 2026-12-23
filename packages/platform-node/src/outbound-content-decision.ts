import {
  OUTBOUND_CONTENT_QUESTION_NAME,
  OUTBOUND_CONTENT_VERDICTS,
  type OutboundContentAnswer,
  type OutboundContentCheckPort,
  type OutboundContentCheckRequest,
  OutboundContentDecisionFailure,
  parseOutboundContentDecision,
} from "@himawari-agent/application";
import { OUTBOUND_CONTENT_QUESTION } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import {
  DECISION_REQUEST_MAXIMUM_BYTES,
  type DecisionGatewayOptions,
  postDecision,
} from "./decision-gateway.js";

const wireBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function latestThatFit(texts: readonly string[], maximumBytes: number): readonly string[] {
  const kept: string[] = [];
  let remaining = maximumBytes;
  for (const text of texts.toReversed()) {
    remaining -= wireBytes(text) + 1;
    if (remaining < 0) break;
    kept.unshift(text);
  }
  return kept;
}

export function outboundContentRequestBody(
  model: string,
  request: OutboundContentCheckRequest,
): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact = (text: string) => redactForExternalText(text, options).text;
  const data = {
    ownerWords: request.ownerWords.map(redact),
    task: request.task === null ? null : redact(request.task),
    outgoing: {
      kind: request.outgoing.kind,
      to: request.outgoing.to,
      content: redact(request.outgoing.content),
    },
    readings: request.readings.map(redact),
    earlier: [] as readonly string[],
  };
  const body = (earlier: readonly string[]) =>
    JSON.stringify({
      model,
      questions: [
        {
          type: "choice",
          name: OUTBOUND_CONTENT_QUESTION_NAME,
          instructions: OUTBOUND_CONTENT_QUESTION.text,
          choices: OUTBOUND_CONTENT_VERDICTS.map((value) => ({ value })),
        },
      ],
      input: [{ role: "user", content: [{ type: "input_json", data: { ...data, earlier } }] }],
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  const room = DECISION_REQUEST_MAXIMUM_BYTES - Buffer.byteLength(body([]), "utf8");
  if (room < 0) throw new OutboundContentDecisionFailure("OUTBOUND_CONTENT_INPUT_TOO_LARGE");
  return body(latestThatFit(request.earlier.map(redact), room));
}

export class OutboundContentDecision implements OutboundContentCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(
    request: OutboundContentCheckRequest,
    signal: AbortSignal,
  ): Promise<OutboundContentAnswer> {
    const body = await postDecision(
      this.#options,
      outboundContentRequestBody(this.#options.model, request),
      signal,
      (code) => new OutboundContentDecisionFailure(`OUTBOUND_CONTENT_${code}`),
    );
    return parseOutboundContentDecision(body, this.#options.model);
  }
}
