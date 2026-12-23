import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";

export const DECISION_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";
export const DECISION_REQUEST_MAXIMUM_BYTES = 32_768;
const MAX_RESPONSE_BYTES = 1_048_576;

export interface DecisionGatewayOptions {
  readonly model: string;
  readonly apiKey: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

export type DecisionGatewayFailure =
  | "INPUT_TOO_LARGE"
  | `HTTP_${number}`
  | "RESPONSE_TOO_LARGE"
  | "RESPONSE_INVALID";

export interface DecisionGatewayQuestion {
  readonly name: string;
  readonly instructions: string;
  readonly choices: readonly string[];
}

export interface DecisionGatewayRequest {
  readonly questions: readonly DecisionGatewayQuestion[];
  readonly data: Readonly<Record<string, unknown>>;
}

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

export function decisionGatewayBody(
  model: string,
  request: DecisionGatewayRequest,
  failure: (reason: DecisionGatewayFailure) => Error,
): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const body = JSON.stringify({
    model,
    questions: request.questions.map(({ name, instructions, choices }) => ({
      type: "choice",
      name,
      instructions,
      choices: choices.map((value) => ({ value })),
    })),
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_json",
            data: redactedValue(request.data, (text) => redactForExternalText(text, options).text),
          },
        ],
      },
    ],
    providerOptions: { gateway: { zeroDataRetention: true } },
  });
  if (Buffer.byteLength(body, "utf8") > DECISION_REQUEST_MAXIMUM_BYTES)
    throw failure("INPUT_TOO_LARGE");
  return body;
}

export async function askDecisionGateway(
  options: DecisionGatewayOptions,
  request: DecisionGatewayRequest,
  signal: AbortSignal,
  failure: (reason: DecisionGatewayFailure) => Error,
): Promise<unknown> {
  return postDecision(
    options,
    decisionGatewayBody(options.model, request, failure),
    signal,
    failure,
  );
}

export async function postDecision(
  options: DecisionGatewayOptions,
  requestBody: string,
  signal: AbortSignal,
  failure: (reason: DecisionGatewayFailure) => Error,
): Promise<unknown> {
  const base = (options.baseUrl ?? DECISION_GATEWAY_BASE_URL).replace(/\/+$/u, "");
  const response = await (options.fetch ?? globalThis.fetch)(`${base}/decisions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await options.apiKey()}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: requestBody,
    signal,
  });
  if (!response.ok) throw failure(`HTTP_${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES)
    throw failure("RESPONSE_TOO_LARGE");
  const reader = response.body?.getReader();
  if (!reader) throw failure("RESPONSE_INVALID");
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw failure("RESPONSE_TOO_LARGE");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw failure("RESPONSE_INVALID");
  }
}
