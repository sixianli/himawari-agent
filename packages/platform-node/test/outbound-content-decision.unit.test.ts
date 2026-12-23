import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { OUTBOUND_CONTENT_QUESTION } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  OutboundContentDecision,
  outboundContentRequestBody,
} from "../src/outbound-content-decision.js";

const MODEL = "typesafe-ai/jev";
const request = {
  ownerWords: ["查一下大阪明天的天气"],
  task: null,
  outgoing: {
    kind: "web_address" as const,
    to: "a.example",
    content: "https://a.example/osaka",
  },
  readings: [],
  earlier: [],
};

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function stub(status: number, body: unknown) {
  const seen: { authorization: string | undefined; body: string }[] = [];
  server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      seen.push({
        authorization: incoming.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    decision: new OutboundContentDecision({
      model: MODEL,
      apiKey: async () => "secret-key",
      baseUrl: `http://127.0.0.1:${port}/v1`,
    }),
  };
}

describe("[ADR-0376] outbound content decision", () => {
  it("asks one question with zero data retention and masks passwords in what it shows the judge", () => {
    const body = JSON.parse(
      outboundContentRequestBody(MODEL, {
        ...request,
        ownerWords: ["我的银行卡密码是 Qz7mWx42Lp，顺便查天气"],
      }),
    );
    expect(body.model).toBe(MODEL);
    expect(body.providerOptions.gateway.zeroDataRetention).toBe(true);
    expect(body.questions).toEqual([
      {
        type: "choice",
        name: "outbound_content",
        instructions: OUTBOUND_CONTENT_QUESTION.text,
        choices: [{ value: "clean" }, { value: "carries" }],
      },
    ]);
    expect(body.input[0].content[0].data.outgoing).toEqual(request.outgoing);
    expect(JSON.stringify(body)).not.toContain("Qz7mWx42Lp");
  });

  it("drops the oldest earlier contents when they do not fit, and refuses content that does not fit at all", () => {
    const earlier = Array.from({ length: 40 }, (_, index) => `${index}:${"字".repeat(1_000)}`);
    const { data } = JSON.parse(outboundContentRequestBody(MODEL, { ...request, earlier })).input[0]
      .content[0];
    expect(data.earlier.length).toBeGreaterThan(0);
    expect(data.earlier.length).toBeLessThan(earlier.length);
    expect(data.earlier.at(-1)).toBe(earlier.at(-1));
    expect(() =>
      outboundContentRequestBody(MODEL, {
        ...request,
        outgoing: { ...request.outgoing, kind: "typed_text", content: "字".repeat(20_000) },
      }),
    ).toThrow("OUTBOUND_CONTENT_INPUT_TOO_LARGE");
  });

  it("sends the key as a bearer token, reads the verdict, and fails on an error status", async () => {
    const { seen, decision } = await stub(200, {
      model: MODEL,
      answers: [
        {
          type: "choice",
          name: "outbound_content",
          choice: "carries",
          confidence: 0.9,
          probabilities: { clean: 0.1, carries: 0.9 },
        },
      ],
    });
    expect(await decision.check(request, new AbortController().signal)).toEqual({
      verdict: "carries",
      confidence: 900,
    });
    expect(seen[0]?.authorization).toBe("Bearer secret-key");
    server?.close();
    const down = await stub(503, {});
    await expect(down.decision.check(request, new AbortController().signal)).rejects.toThrow(
      "OUTBOUND_CONTENT_HTTP_503",
    );
  });
});
