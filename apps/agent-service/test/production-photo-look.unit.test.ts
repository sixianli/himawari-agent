import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { PHOTOS_LOOK } from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { expect, it } from "vitest";
import { createProductionModelComposition } from "../src/production-model-composition.js";
import { auxiliaryModelDescriptor } from "./auxiliary-model-composition.fixture.js";

const SHEET = {
  mimeType: "image/jpeg",
  data: Buffer.from([0xff, 0xd8, 0xff, 9]).toString("base64"),
};
const SEES = "example/sees";
const BLIND = "example/blind";
const SAW = "1：去北京的机票";

function chunk(choices: readonly unknown[], rest: Record<string, unknown> = {}): string {
  const body = { id: "c", object: "chat.completion.chunk", created: 1, model: SEES, choices };
  return `data: ${JSON.stringify({ ...body, ...rest })}\n\n`;
}

function looking() {
  const sent: string[] = [];
  const used: unknown[] = [];
  const adapters = createReferenceAdapterSet();
  const composition = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId: createOwnerId("owner:photo-look"),
    agentId: createAgentId("agent:photo-look"),
    descriptors: [
      { ...auxiliaryModelDescriptor(SEES), model: "sees", input: ["text", "image"] },
      { ...auxiliaryModelDescriptor(BLIND), model: "blind", priority: 2 },
    ],
    handles: adapters.secret,
    secretSource: {
      kind: "macos-keychain" as const,
      productionSuitable: true,
      resolve: async () => "fixture-provider-value",
    },
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: adapters.clock,
    usage: {
      store: { record: async (record: unknown) => void used.push(record) },
      onFailure: (error: unknown) => {
        throw error;
      },
    } as never,
    fetch: async (_url, init) => {
      sent.push(String(init?.body));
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
  return { look: composition.lookAtPhotos, sent, used };
}

it("小图用这一轮的模型单独发一次请求，带着要找什么，用量记账", async () => {
  const { look, sent, used } = looking();
  expect(await look?.({ modelRef: SEES, asked: "去北京那张机票", sheet: SHEET })).toBe(SAW);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(SHEET.data);
  expect(sent[0]).toContain("去北京那张机票");
  expect(sent[0]).toContain(PHOTOS_LOOK.text.split("\n")[0]);
  expect(used).toMatchObject([{ purpose: "chat", inputTokens: 900, outputTokens: 12 }]);
});

it("[reverse] 看不了图的模型、不是 JPEG 的图，一次请求都不发", async () => {
  const { look, sent } = looking();
  expect(await look?.({ modelRef: BLIND, asked: "机票", sheet: SHEET })).toBeNull();
  expect(
    await look?.({ modelRef: SEES, asked: "机票", sheet: { ...SHEET, mimeType: "image/png" } }),
  ).toBeNull();
  expect(sent).toEqual([]);
});
