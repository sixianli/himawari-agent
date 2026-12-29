import { PHOTOS_LOOK } from "@himawari-agent/prompt-catalog";
import { ConfiguredPiModelBindingPort } from "@himawari-agent/runtime-pi";
import { testModelEgress } from "@himawari-agent/testing";
import { afterEach, expect, it } from "vitest";
import { photoLook } from "../src/production-photo-look.js";

const SHEET = {
  mimeType: "image/jpeg",
  data: Buffer.from([0xff, 0xd8, 0xff, 9]).toString("base64"),
};
const SEES = "example/sees";
const BLIND = "example/blind";
const SAW = "1：去北京的机票";
const opened: ConfiguredPiModelBindingPort[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((models) => models.close()));
});

function looking() {
  const sent: string[] = [];
  const used: unknown[] = [];
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [SEES, BLIND].map((ref) => ({
      ref,
      routingClass: "primary" as const,
      priority: 1,
      provider: "magpie" as const,
      model: ref,
      version: "v1",
      name: ref,
      api: "openai-completions" as const,
      baseUrl: "http://127.0.0.1:9/v1",
      reasoning: false,
      input: ref === SEES ? ["text" as const, "image" as const] : ["text" as const],
      cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 100_000,
      maxTokens: 8_000,
      capabilities: ["text"],
      disclosure: "external_remote" as const,
      secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
    })),
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  opened.push(models);
  const look = photoLook({
    models,
    egress: testModelEgress(),
    onUsage: (usage) => used.push(usage),
    fetch: async (_url, init) => {
      sent.push(String(init?.body));
      const chunk = (choices: unknown[], rest = {}) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: SEES, choices, ...rest })}\n\n`;
      return new Response(
        [
          chunk([{ index: 0, delta: { role: "assistant", content: SAW }, finish_reason: null }]),
          chunk([{ index: 0, delta: {}, finish_reason: "stop" }]),
          chunk([], { usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 } }),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { look, sent, used };
}

it("小图单独发一次请求，带着要找什么，用量记账", async () => {
  const { look, sent, used } = looking();
  expect(await look({ modelRef: SEES, asked: "去北京那张机票", sheet: SHEET })).toBe(SAW);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(SHEET.data);
  expect(sent[0]).toContain("去北京那张机票");
  expect(sent[0]).toContain(PHOTOS_LOOK.text.split("\n")[0]);
  expect(used).toMatchObject([{ inputTokens: 900, outputTokens: 12 }]);
});

it("[reverse] 看不了图的模型、不是 JPEG 的图，一次请求都不发", async () => {
  const { look, sent } = looking();
  expect(await look({ modelRef: BLIND, asked: "机票", sheet: SHEET })).toBeNull();
  expect(
    await look({ modelRef: SEES, asked: "机票", sheet: { ...SHEET, mimeType: "image/png" } }),
  ).toBeNull();
  expect(sent).toEqual([]);
});
