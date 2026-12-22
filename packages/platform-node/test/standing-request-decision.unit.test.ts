import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { StandingRequestQuestion } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { StandingRequestDecision } from "../src/standing-request-decision.js";

const MODEL = "typesafe-ai/jev";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function stub(status: number, body: unknown) {
  const received: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const { port } = server.address() as AddressInfo;
  const decision = new StandingRequestDecision({
    model: MODEL,
    apiKey: async () => "secret-key",
    baseUrl: `http://127.0.0.1:${port}`,
  });
  return { received, decision };
}

const answer = (yes: number, model = MODEL) => ({
  model,
  answers: [
    {
      type: "choice",
      name: "standing_request",
      probabilities: [
        { value: "yes", probability: yes },
        { value: "no", probability: 1 - yes },
      ],
    },
  ],
});

const question: StandingRequestQuestion = {
  change: "add",
  ownerMessage: "以后发票都转给会计。",
  quote: "以后发票都转给会计。",
  himawariBefore: null,
  rule: "收到发票就转给会计",
  existing: null,
};

const ask = (decision: StandingRequestDecision, asked = question) =>
  decision.yesPermille(asked, new AbortController().signal);

describe("[ADR-0374] standing request decision", () => {
  it("masks every secret in the question before it leaves this computer", async () => {
    const { received, decision } = await stub(200, answer(0.97));
    const secret = "我的银行卡密码是 Qz7mWx42Lp。";
    expect(
      await ask(decision, {
        change: "replace",
        ownerMessage: secret,
        quote: secret,
        himawariBefore: secret,
        rule: secret,
        existing: secret,
      }),
    ).toBe(970);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toContain("Qz7mWx42Lp");
    expect(received[0]).toContain("我的银行卡密码是");
    expect(JSON.parse(received[0] ?? "")).toMatchObject({
      model: MODEL,
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  });

  it.each([
    ["STANDING_REQUEST_HTTP_429", 429, {}],
    ["STANDING_REQUEST_MODEL_MISMATCH", 200, answer(0.99, "other")],
    ["STANDING_REQUEST_ANSWER_INVALID", 200, { model: MODEL, answers: [] }],
  ])("fails with %s instead of guessing", async (code, status, body) => {
    const { decision } = await stub(status, body);
    await expect(ask(decision)).rejects.toThrow(code);
  });

  it("does not send a question that is too large", async () => {
    const { received, decision } = await stub(200, answer(0.99));
    await expect(ask(decision, { ...question, rule: "字".repeat(40_000) })).rejects.toThrow(
      "STANDING_REQUEST_INPUT_TOO_LARGE",
    );
    expect(received).toEqual([]);
  });
});
