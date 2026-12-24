import { expect, it } from "vitest";
import {
  observeProviderResponses,
  type ProviderResponse,
} from "../src/provider-response-observation.js";

const run = async (response: Response, input: unknown = "https://provider.test:8443/v1/chat") => {
  const seen: ProviderResponse[] = [];
  const fetch = observeProviderResponses(
    (async () => response) as unknown as typeof globalThis.fetch,
    (observed) => seen.push(observed),
  );
  const result = await fetch(input as string, { method: "POST" });
  return { seen, result };
};

it("records status, retry hints, the answering provider, its words and only the host of a rejected response", async () => {
  const { seen, result } = await run(
    new Response('{"error":{"message":"subscription has ended"}}', {
      status: 403,
      headers: {
        "retry-after": "7",
        "x-should-retry": "true",
        "x-magpie-provider": "opencode-go",
        "x-magpie-model": "opencode-go/model-1",
      },
    }),
  );
  expect(result.status).toBe(403);
  expect(await result.text()).toBe('{"error":{"message":"subscription has ended"}}');
  expect(seen).toEqual([
    {
      status: 403,
      retryAfter: "7",
      shouldRetry: "true",
      host: "provider.test:8443",
      provider: "opencode-go",
      model: "opencode-go/model-1",
      detail: '{"error":{"message":"subscription has ended"}}',
      refusal: { reason: "refused", words: "subscription has ended" },
    },
  ]);
});

it("prefers retry-after-ms and cuts provider-controlled header text and words", async () => {
  const { seen } = await run(
    new Response(`é${"y".repeat(500)}`, {
      status: 503,
      headers: { "retry-after-ms": "1500", "x-should-retry": "x".repeat(400) },
    }),
  );
  expect(seen[0]?.retryAfter).toBe("1500ms");
  expect(seen[0]?.shouldRetry).toHaveLength(128);
  expect(seen[0]?.detail).toHaveLength(400);
  expect(seen[0]?.detail.startsWith("?y")).toBe(true);
});

it("reads the reason from the whole body, not from the part kept for the log", async () => {
  const { seen } = await run(
    new Response(
      JSON.stringify({
        error: {
          type: "invalid_request_error",
          message: `Your credit balance is too low${" ".repeat(500)}`,
        },
      }),
      { status: 400 },
    ),
  );
  expect(seen[0]?.detail).toHaveLength(400);
  expect(seen[0]?.refusal).toEqual({
    reason: "quota_exceeded",
    words: "Your credit balance is too low",
  });
});

it("reads the host from a request-like object", async () => {
  const { seen } = await run(new Response("{}", { status: 500 }), {
    url: "https://other.test/v1",
  });
  expect(seen[0]?.host).toBe("other.test");
});

it("REVERSE: a successful response is reported without reading its body and never carries a path", async () => {
  const { seen, result } = await run(new Response("streamed answer", { status: 200 }));
  expect(seen).toEqual([
    {
      status: 200,
      retryAfter: null,
      shouldRetry: null,
      host: "provider.test:8443",
      provider: null,
      model: null,
      detail: "",
      refusal: null,
    },
  ]);
  expect(await result.text()).toBe("streamed answer");
  const { seen: rejected } = await run(new Response("{}", { status: 429 }));
  expect(JSON.stringify(rejected)).not.toContain("/v1/chat");
});
