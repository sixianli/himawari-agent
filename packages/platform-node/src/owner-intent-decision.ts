import {
  OUTSIDE_EFFECT_QUESTION_NAME,
  OUTSIDE_EFFECT_VERDICTS,
  OWNER_INTENT_QUESTION_NAME,
  type OwnerIntentCheckPort,
  type OwnerIntentCheckRequest,
  OwnerIntentDecisionFailure,
  parseOwnerIntentDecision,
} from "@himawari-agent/application";
import { OUTSIDE_EFFECT_QUESTION, OWNER_INTENT_QUESTION } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import {
  DECISION_REQUEST_MAXIMUM_BYTES,
  type DecisionGatewayOptions,
  postDecision,
} from "./decision-gateway.js";

export type OwnerIntentDecisionOptions = DecisionGatewayOptions;

type Redactor = (text: string) => string;

function redactedValue(value: unknown, redact: Redactor): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((entry) => redactedValue(entry, redact));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        redact(key),
        redactedValue(entry, redact),
      ]),
    );
  return value;
}

export function ownerIntentRequestBody(model: string, request: OwnerIntentCheckRequest): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact: Redactor = (text) => redactForExternalText(text, options).text;
  const body = JSON.stringify({
    model,
    questions: [
      {
        type: "choice",
        name: OWNER_INTENT_QUESTION_NAME,
        instructions: OWNER_INTENT_QUESTION.text,
        choices: [{ value: "explicit" }, { value: "not_explicit" }],
      },
      ...(request.action.outsideEffectUnknown
        ? [
            {
              type: "choice",
              name: OUTSIDE_EFFECT_QUESTION_NAME,
              instructions: OUTSIDE_EFFECT_QUESTION.text,
              choices: OUTSIDE_EFFECT_VERDICTS.map((value) => ({ value })),
            },
          ]
        : []),
    ],
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_json",
            data: {
              ownerWords: request.ownerWords.map(redact),
              action: {
                tool: request.action.tool,
                operation: request.action.operation,
                parameters: redactedValue(request.action.parameters, redact),
              },
            },
          },
        ],
      },
    ],
    providerOptions: { gateway: { zeroDataRetention: true } },
  });
  if (Buffer.byteLength(body, "utf8") > DECISION_REQUEST_MAXIMUM_BYTES)
    throw new OwnerIntentDecisionFailure("OWNER_INTENT_INPUT_TOO_LARGE");
  return body;
}

export class OwnerIntentDecision implements OwnerIntentCheckPort {
  readonly #options: OwnerIntentDecisionOptions;

  constructor(options: OwnerIntentDecisionOptions) {
    this.#options = options;
  }

  async check(request: OwnerIntentCheckRequest, signal: AbortSignal): Promise<unknown> {
    const body = await postDecision(
      this.#options,
      ownerIntentRequestBody(this.#options.model, request),
      signal,
      (code) => new OwnerIntentDecisionFailure(`OWNER_INTENT_${code}`),
    );
    return parseOwnerIntentDecision(body, this.#options.model, {
      outsideEffect: request.action.outsideEffectUnknown === true,
    });
  }
}
