import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";

const MAX_REQUEST_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 1_048_576;

export interface GatewayDecisionOptions {
  readonly model: string;
  readonly apiKey: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

export const DECISION_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";

export interface GatewayDecisionRequest {
  readonly questions: readonly unknown[];
  readonly data: unknown;
}

export function gatewayChoiceQuestion(
  name: string,
  instructions: string,
  choices: readonly string[],
) {
  return { type: "choice", name, instructions, choices: choices.map((value) => ({ value })) };
}

function redacted(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((entry) => redacted(entry, redact));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redacted(entry, redact)]),
    );
  return value;
}

function requestBody(model: string, { questions, data }: GatewayDecisionRequest): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  return JSON.stringify({
    model,
    questions,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_json",
            data: redacted(data, (text) => redactForExternalText(text, options).text),
          },
        ],
      },
    ],
    providerOptions: { gateway: { zeroDataRetention: true } },
  });
}

export async function askGatewayDecision(
  options: GatewayDecisionOptions,
  request: GatewayDecisionRequest,
  signal: AbortSignal,
  failure: (reason: string) => Error,
): Promise<unknown> {
  const body = requestBody(options.model, request);
  if (Buffer.byteLength(body, "utf8") > MAX_REQUEST_BYTES) throw failure("INPUT_TOO_LARGE");
  const base = (options.baseUrl ?? DECISION_GATEWAY_BASE_URL).replace(/\/+$/u, "");
  const response = await (options.fetch ?? globalThis.fetch)(`${base}/decisions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await options.apiKey()}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body,
    signal,
  });
  if (!response.ok) throw failure(`HTTP_${response.status}`);
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body?.getReader();
  if (!reader) throw failure("RESPONSE_INVALID");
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
