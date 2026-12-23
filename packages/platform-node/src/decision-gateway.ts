export const DECISION_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";
export const DECISION_REQUEST_MAXIMUM_BYTES = 32_768;
const MAX_RESPONSE_BYTES = 1_048_576;

export interface DecisionGatewayOptions {
  readonly model: string;
  readonly apiKey: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

export async function postDecision(
  options: DecisionGatewayOptions,
  requestBody: string,
  signal: AbortSignal,
  failure: (code: string) => Error,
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
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_RESPONSE_BYTES) throw failure("RESPONSE_TOO_LARGE");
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
