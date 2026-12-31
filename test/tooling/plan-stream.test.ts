import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  type PlanApi,
  type PlanPiece,
  type PlanTurn,
  planApi,
  planBody,
  planStream,
  planUpstream,
} from "../../scripts/evals/plan-stream.ts";

const KEY = "key-for-this-test";
const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const TURNS: readonly PlanTurn[] = [
  { role: "user", content: "明天会下雨吗" },
  {
    role: "assistant",
    content: [{ type: "tool_use", id: "t1", name: "weather", input: { city: "东京" } }],
  },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "有雨" }] },
];
const TOOL = { name: "weather", description: "查天气", input_schema: { type: "object" } };

async function asked(api: PlanApi, events: readonly unknown[], status = 200) {
  const seen: { url?: string; headers?: IncomingHttpHeaders; body?: Record<string, unknown> } = {};
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      Object.assign(seen, { url: request.url, headers: request.headers, body: JSON.parse(body) });
      response.writeHead(status, { "content-type": "text/event-stream" });
      for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise((resolve) => server.close(resolve)));
  const upstream = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const body = planBody(api, {
    model: "a-model",
    effort: "low",
    maxTokens: 100,
    system: "规矩",
    tools: [TOOL],
    turns: TURNS,
  });
  const pieces: PlanPiece[] = [];
  const reading = (async () => {
    for await (const piece of planStream({ api, upstream, apiKey: KEY, session: "talk", body }))
      pieces.push(piece);
  })();
  return { seen, pieces, reading };
}

describe("[ADR-0428] 通话考试照型号自己的接口问", () => {
  it("chat completions：以前调用过的工具照样带上，答话、工具、用量都读得出来", async () => {
    const { seen, pieces, reading } = await asked("openai-completions", [
      { choices: [{ delta: { content: "会" } }] },
      { choices: [{ delta: { tool_calls: [{ function: { name: "weather", arguments: "" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ function: { arguments: "{}" } }] } }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 9,
          prompt_tokens_details: { cached_tokens: 80 },
        },
      },
    ]);
    await reading;
    expect(seen.url).toBe("/v1/chat/completions");
    expect(seen.headers).toMatchObject({
      authorization: `Bearer ${KEY}`,
      "x-opencode-session": "talk",
    });
    expect(seen.body).toMatchObject({
      reasoning_effort: "low",
      messages: [
        { role: "system", content: "规矩" },
        { role: "user", content: "明天会下雨吗" },
        {
          role: "assistant",
          tool_calls: [
            {
              id: "t1",
              type: "function",
              function: { name: "weather", arguments: '{"city":"东京"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "t1", content: "有雨" },
      ],
      tools: [{ type: "function", function: { name: "weather", parameters: { type: "object" } } }],
    });
    expect(pieces).toEqual([
      { text: "会" },
      { tool: "weather" },
      {},
      { usage: { input: 20, output: 9, cacheRead: 80 } },
    ]);
  });

  it("messages：原来的问法一个字不变", async () => {
    const { seen, pieces, reading } = await asked("anthropic-messages", [
      {
        type: "message_start",
        message: { usage: { input_tokens: 20, cache_read_input_tokens: 80 } },
      },
      { type: "content_block_start", content_block: { type: "tool_use", name: "weather" } },
      { type: "content_block_delta", delta: { text: "会" } },
      { type: "message_delta", delta: {}, usage: { output_tokens: 9 } },
    ]);
    await reading;
    expect(seen.url).toBe("/v1/messages");
    expect(seen.headers).toMatchObject({ "x-api-key": KEY, "x-opencode-session": "talk" });
    expect(seen.body).toEqual({
      model: "a-model",
      max_tokens: 100,
      stream: true,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      system: "规矩",
      tools: [TOOL],
      messages: TURNS,
    });
    expect(pieces).toEqual([
      { usage: { input: 20, cacheRead: 80 } },
      { tool: "weather" },
      { text: "会" },
      { usage: { output: 9 } },
    ]);
  });

  it("反向：被拒绝、中途出错都算没答上来，不当成答完了", async () => {
    const refused = await asked("openai-completions", [], 429);
    await expect(refused.reading).rejects.toThrow("EVAL_GATEWAY_429");
    const broken = await asked("openai-completions", [
      { choices: [{ delta: { content: "会" } }] },
      { error: { message: "overloaded" } },
    ]);
    await expect(broken.reading).rejects.toThrow("EVAL_STREAM");
  });

  it("没写接口就照 DeepSeek 的问法，写错了当场说", () => {
    expect(planUpstream(planApi({}), {})).toBe("https://opencode.ai/inference/go/anthropic/v1");
    expect(planUpstream(planApi({ EVAL_MODEL_API: "openai-completions" }), {})).toBe(
      "https://opencode.ai/inference/go/openai/v1",
    );
    expect(() => planApi({ EVAL_MODEL_API: "something" })).toThrow("EVAL_MODEL_API_UNKNOWN");
  });
});
