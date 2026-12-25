// biome-ignore-all lint/complexity/useLiteralKeys: request bodies are read as records
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ConfiguredPiModelBindingPort, type PhoneTalkUsage, PiPhoneTalk } from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

type Body = Record<string, unknown>;

const TALKER = "example/quick-talker";
const REPLY = '{"lead":"ありがとうございます。","say":"十九時でお願いします。","end":null}';
const servers: Server[] = [];
const opened: ConfiguredPiModelBindingPort[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((models) => models.close()));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

function sse(type: string, data: Body): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function spoken(text: string, stop: string): string {
  return [
    sse("message_start", {
      message: {
        id: "m-1",
        type: "message",
        role: "assistant",
        model: TALKER,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 40, cache_read_input_tokens: 900, output_tokens: 0 },
      },
    }),
    sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    ...(text.match(/.{1,6}/gu) ?? []).map((piece) =>
      sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } }),
    ),
    sse("content_block_stop", { index: 0 }),
    sse("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 30 } }),
    sse("message_stop", {}),
  ].join("");
}

type Answer = "never" | number | { text: string; stop: string };

async function talker(...answers: readonly [Answer, ...Answer[]]) {
  const seen: Body[] = [];
  const used: PhoneTalkUsage[] = [];
  const server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    seen.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body);
    const answer = answers[Math.min(seen.length, answers.length) - 1];
    if (answer === undefined || answer === "never") return;
    if (typeof answer === "number") {
      response.writeHead(answer, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "no" } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(spoken(answer.text, answer.stop));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: TALKER,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: TALKER,
        version: "v1",
        name: "talker",
        api: "openai-completions",
        nativeApi: "anthropic-messages",
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        reasoning: true,
        input: ["text"],
        cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
        contextWindow: 200_000,
        maxTokens: 32_768,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  opened.push(models);
  const talk = new PiPhoneTalk({
    binding: () => models.resolve(TALKER),
    modelRef: TALKER,
    egress: testModelEgress(),
    maxOutputTokens: 1_500,
    timeoutMs: 1_500,
    asksAgainAfterMs: 600,
    onUsage: (usage) => used.push(usage),
  });
  return { talk, seen, used };
}

const SO_FAR = {
  system: "あなたは電話係。",
  messages: [
    { role: "user", content: "カード" },
    { role: "assistant", content: "もしもし。" },
    { role: "user", content: "はい、鮨みなとです。" },
  ],
} as const;

describe("PiPhoneTalk", () => {
  it("[ADR-0402] shows the reply while it is being written and sends the whole call each time", async () => {
    const { talk, seen, used } = await talker({ text: REPLY, stop: "end_turn" });
    const written: string[] = [];
    const reply = await talk.next(SO_FAR, new AbortController().signal, (soFar) =>
      written.push(soFar),
    );
    expect(reply).toBe(REPLY);
    expect(written.length).toBeGreaterThan(3);
    expect(written.every((soFar) => REPLY.startsWith(soFar))).toBe(true);
    const [asked] = seen;
    expect(asked?.["max_tokens"]).toBe(1_500);
    expect(asked?.["thinking"]).toEqual({ type: "disabled" });
    expect(JSON.stringify(asked?.["system"])).toContain(SO_FAR.system);
    expect((asked?.["messages"] as readonly { role: string }[]).map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(used).toEqual([
      expect.objectContaining({ model: TALKER, cacheReadTokens: 900, outputTokens: 30 }),
    ]);
  });

  it("never sends a password that ended up in the conversation", async () => {
    const key = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
    const { talk, seen } = await talker({ text: REPLY, stop: "end_turn" });
    await talk.next(
      { ...SO_FAR, messages: [{ role: "user", content: `備考：${key}` }] },
      new AbortController().signal,
      () => undefined,
    );
    expect(JSON.stringify(seen)).not.toContain(key);
  });

  it.each([
    { name: "a reply that was cut off", answer: { text: REPLY, stop: "max_tokens" }, asked: 1 },
    { name: "a refused request", answer: 429, asked: 2 },
    { name: "a model that never answers", answer: "never" as const, asked: 2 },
  ])("[ADR-0402] does not take $name for something to say", async ({ answer, asked }) => {
    const { talk, seen } = await talker(answer);
    await expect(
      talk.next(SO_FAR, new AbortController().signal, () => undefined),
    ).rejects.toThrow();
    expect(seen).toHaveLength(asked);
  });

  it.each([
    { name: "keeps the shop waiting", first: "never" as const },
    { name: "is refused", first: 503 },
  ])("[ADR-0402] asks once more when the first request $name", async ({ first }) => {
    const { talk, seen, used } = await talker(first, { text: REPLY, stop: "end_turn" });
    const written: string[] = [];
    const reply = await talk.next(SO_FAR, new AbortController().signal, (soFar) =>
      written.push(soFar),
    );
    expect(reply).toBe(REPLY);
    expect(written.at(-1)).toBe(REPLY);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
    expect(used).toHaveLength(1);
  });

  it("stops at once when the shop talks over it", async () => {
    const { talk } = await talker("never");
    const stop = new AbortController();
    const asked = talk.next(SO_FAR, stop.signal, () => undefined);
    setTimeout(() => stop.abort(new Error("SHOP_TALKS")), 20);
    await expect(asked).rejects.toThrow("SHOP_TALKS");
  });
});
