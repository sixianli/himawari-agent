import { wordsForWhatWentWrong } from "@himawari-agent/application";
import { VIEW_WATCH_CONFIRM } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  ConfiguredPiModelBindingPort,
  PiPictureGlance,
} from "@himawari-agent/runtime-pi";
import { testModelEgress } from "@himawari-agent/testing";
import { expect, it } from "vitest";
import { auxiliaryModelDescriptor } from "./auxiliary-model-composition.fixture.js";

const SEES = "example/sees";
const WATCH = {
  kind: "doing" as const,
  step: "把盖子拧紧",
  right: "盖子拧到底",
  wrong: "盖子拿下来了",
  often: "拧反方向",
};
const picture = (last: number) => ({
  mimeType: "image/jpeg" as const,
  bytes: new Uint8Array([0xff, 0xd8, 0xff, last]),
});
const SEEN = { earlier: [picture(1)], justNow: [picture(2), picture(3)] };
const SAID = "拧反了，顺时针拧紧";

function chunk(choices: readonly unknown[]): string {
  const body = { id: "c", object: "chat.completion.chunk", created: 1, model: SEES, choices };
  return `data: ${JSON.stringify(body)}\n\n`;
}

async function mainModel(answers: (asked: number) => string) {
  const sent: string[] = [];
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [{ ...auxiliaryModelDescriptor(SEES), model: "sees", input: ["text", "image"] }],
    secretSource: { productionSuitable: true, resolve: async () => "fixture-provider-value" },
  });
  const glance = new PiPictureGlance({
    egress: testModelEgress(),
    model: boundPictureModel(await models.resolve(SEES)),
    prompt: VIEW_WATCH_CONFIRM.text,
    maxOutputTokens: 200,
    timeoutMs: 5_000,
    fetch: async (_url, init) => {
      const content = answers(sent.push(String(init?.body)));
      return new Response(
        [
          chunk([{ index: 0, delta: { role: "assistant", content }, finish_reason: null }]),
          chunk([{ index: 0, delta: {}, finish_reason: "stop" }]),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const look = (seen: Parameters<typeof wordsForWhatWentWrong>[2]) =>
    wordsForWhatWentWrong(glance, WATCH, seen, new AbortController().signal);
  return { look, sent };
}

it("[ADR-0401] 每一遍都说错了才开口，更早的画面排在前面，写明有几张", async () => {
  const { look, sent } = await mainModel(() => SAID);
  expect(await look(SEEN)).toBe(SAID);
  expect(sent.length).toBeGreaterThan(1);
  for (const body of sent) {
    const places = [
      JSON.stringify('"earlier":1').slice(1, -1),
      ...[...SEEN.earlier, ...SEEN.justNow].map(({ bytes }) =>
        Buffer.from(bytes).toString("base64"),
      ),
    ].map((piece) => body.indexOf(piece));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((left, right) => left - right));
  }
});

it("[reverse] 有一遍说没事就不出声", async () => {
  const { look, sent } = await mainModel((asked) => (asked === 2 ? "没事。" : SAID));
  expect(await look(SEEN)).toBeNull();
  expect(sent.length).toBeGreaterThan(1);
});

it("[reverse] 刚开始盯、没有更早的画面可比，一遍都不问", async () => {
  const { look, sent } = await mainModel(() => SAID);
  expect(await look({ ...SEEN, earlier: [] })).toBeNull();
  expect(sent).toEqual([]);
});
