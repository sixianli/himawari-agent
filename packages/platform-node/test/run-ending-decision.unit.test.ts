import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RunEndingCheckRequest } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { RunEndingDecision, runEndingRequestBody } from "../src/run-ending-decision.js";

const MODEL = "typesafe-ai/jev";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const request: RunEndingCheckRequest = {
  before: [
    { from: "user", text: "早" },
    { from: "himawari", text: "早上好" },
  ],
  ask: ["今天有什么新闻"],
  reply: "没查到。",
  steps: [{ tool: "web_search", outcome: "failed" }],
  tools: ["web_search", "browser_open"],
  waiting: [{ kind: "reminder", title: "给房东回电话" }],
};

const sent = (body: string) =>
  JSON.parse(body) as {
    model: string;
    questions: { name: string; choices: { value: string }[] }[];
    input: { content: { data: RunEndingCheckRequest }[] }[];
    providerOptions: { gateway: { zeroDataRetention: boolean } };
  };
const dataOf = (body: string) => sent(body).input[0]?.content[0]?.data;

describe("[ADR-0400] asking the decision model how a run ended", () => {
  it("asks both questions with zero data retention and gives the words, the steps and what is waiting", () => {
    const body = runEndingRequestBody(MODEL, request);
    expect(sent(body).providerOptions.gateway.zeroDataRetention).toBe(true);
    expect(sent(body).questions.map(({ name }) => name)).toEqual(["ending", "proof"]);
    expect(sent(body).questions[1]?.choices).toEqual([{ value: "untested" }, { value: "fine" }]);
    expect(dataOf(body)).toEqual(request);
  });

  it("sends no raw secret from any of the words", () => {
    const secret = "我的银行卡密码是 Qz7mWx42Lp";
    const body = runEndingRequestBody(MODEL, {
      ...request,
      before: [{ from: "user", text: secret }],
      ask: [secret],
      reply: secret,
      waiting: [{ kind: "reminder", title: secret }],
    });
    expect(body).not.toContain("Qz7mWx42Lp");
  });

  it("drops the oldest words and steps first when the request is too large, and never the ask or the reply", () => {
    const body = runEndingRequestBody(MODEL, {
      ...request,
      before: [
        { from: "user", text: "旧".repeat(9_000) },
        { from: "himawari", text: "最近一句" },
      ],
      steps: Array.from({ length: 900 }, (_, index) => ({
        tool: index === 899 ? "last_step" : "web_search",
        outcome: "succeeded" as const,
      })),
    });
    const kept = dataOf(body);
    expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(32_768);
    expect(kept?.steps.at(-1)?.tool).toBe("last_step");
    expect(kept?.before.map(({ text }) => text)).not.toContain("旧".repeat(9_000));
    expect(kept).toMatchObject({ ask: request.ask, reply: request.reply });
    expect(() => runEndingRequestBody(MODEL, { ...request, reply: "字".repeat(12_000) })).toThrow(
      "RUN_ENDING_INPUT_TOO_LARGE",
    );
  });

  it("returns the shares from the gateway and names the failure otherwise", async () => {
    const shares = {
      delivered: 0,
      needs_user: 0,
      waiting: 0,
      cannot: 0,
      stopped_short: 1,
      asked_back: 0,
      promised_later: 0,
    };
    let status = 200;
    server = createServer((incoming, response) => {
      incoming.resume();
      incoming.on("end", () => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: MODEL,
            answers: [
              {
                type: "choice",
                name: "ending",
                choice: "stopped_short",
                confidence: 1,
                probabilities: shares,
              },
              {
                type: "choice",
                name: "proof",
                choice: "fine",
                confidence: 1,
                probabilities: { untested: 0, fine: 1 },
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const decision = new RunEndingDecision({
      model: MODEL,
      apiKey: async () => "key",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    });
    const signal = new AbortController().signal;
    expect(await decision.check(request, signal)).toEqual({
      ending: shares,
      proof: { choice: "fine", confidence: 1000 },
    });
    status = 503;
    await expect(decision.check(request, signal)).rejects.toThrow("RUN_ENDING_HTTP_503");
  });
});
