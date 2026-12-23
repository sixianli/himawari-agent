export const DECISION_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";
const MAX_RESPONSE_BYTES = 1_048_576;

export interface DecisionGatewayOptions {
  readonly model: string;
  readonly apiKey: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

export async function requestDecision(
  options: DecisionGatewayOptions,
  request: {
    readonly body: string;
    readonly signal: AbortSignal;
    readonly failure: (code: string) => Error;
  },
): Promise<unknown> {
  const { failure } = request;
  const base = (options.baseUrl ?? DECISION_GATEWAY_BASE_URL).replace(/\/+$/u, "");
  const response = await (options.fetch ?? globalThis.fetch)(`${base}/decisions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await options.apiKey()}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: request.body,
    signal: request.signal,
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
