import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ModelUsageObservation, ModelUsageStorePort } from "@himawari-agent/application";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createProductionModelComposition } from "../../apps/agent-service/src/production-model-composition.ts";
import { agentId, ownerId, send, signedRequest } from "../fixtures/device-api-harness.ts";
import {
  closeVoiceCallServers,
  until,
  VIEW,
  voiceCallServer,
} from "../fixtures/voice-call-server.ts";

const PATH = "/api/device/v1/voice/pictures";
const MARK = "PICTURE-BYTES-THAT-MUST-NOT-STAY";
const EYE = VIEW.eyeModelRef;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await closeVoiceCallServers();
  await Promise.all(closers.splice(0).map((close) => close()));
});

function jpeg(mark: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    Buffer.from(`${MARK}:${mark}`),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function descriptor(model: string, baseUrl: string, input: readonly ("text" | "image")[]) {
  return {
    ref: model,
    routingClass: "primary" as const,
    priority: 1,
    provider: "magpie" as const,
    model,
    version: "v1",
    name: model,
    api: "openai-completions" as const,
    baseUrl,
    reasoning: false,
    input,
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    contextWindow: 200_000,
    maxTokens: 32_768,
    capabilities: ["text"],
    disclosure: "external_remote" as const,
    secretRequirement: {
      secretRef: "k",
      secretVersion: "v1",
      purpose: "model-provider-auth" as const,
    },
  };
}

async function pictureModels(answer: (system: string) => string) {
  const seen: { system: string; pictures: string[]; words: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const { model, messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const parts: { type: string; text?: string; image_url?: { url: string } }[] =
        messages.at(-1).content;
      const system = JSON.stringify(messages[0]);
      seen.push({
        system,
        pictures: parts.flatMap(({ image_url }) =>
          image_url
            ? [Buffer.from(image_url.url.split(",")[1] as string, "base64").toString("latin1")]
            : [],
        ),
        words: parts.at(-1)?.text ?? "",
      });
      const frame = (value: object) =>
        response.write(`data: ${JSON.stringify({ id: "g", model, ...value })}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream" });
      frame({ choices: [{ index: 0, delta: { content: answer(system) } }] });
      frame({
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            delta: {},
          },
        ],
        usage: { prompt_tokens: 900, completion_tokens: 30 },
      });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const adapters = createReferenceAdapterSet();
  const spent: ModelUsageObservation[] = [];
  const answeredBy: string[] = [];
  const models = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId,
    agentId,
    descriptors: [descriptor(EYE, baseUrl, ["text", "image"])],
    handles: adapters.secret,
    secretSource: {
      kind: "macos-keychain",
      productionSuitable: true,
      resolve: async () => "loopback-fixture-key",
    },
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: { now: () => "2026-12-30T01:00:00.000Z" },
    usage: {
      store: { record: async (usage) => void spent.push(usage) } as ModelUsageStorePort,
      onFailure: (error) => {
        throw error;
      },
    },
    onModelResponse: ({ modelRef, status }) => answeredBy.push(`${modelRef} ${status}`),
  });
  closers.push(() => models.close());
  return { seen, spent, answeredBy, voicePictures: models.voicePictures };
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const file = path.join(directory, name);
    const found = statSync(file);
    return found.isDirectory() ? filesUnder(file) : found.isFile() ? [file] : [];
  });
}

async function showing(sightOf: string, answer: (system: string) => string = () => "") {
  const models = await pictureModels(answer);
  const s = await voiceCallServer({
    voicePictures: models.voicePictures,
    sightOf: () => sightOf,
  });
  const callId = randomUUID();
  const phone = await s.dial(callId);
  await phone.hears("state", ({ state }) => state === "live");
  const show = (at: number, options: { call?: string; body?: Buffer; type?: string } = {}) =>
    send(
      s.h,
      signedRequest(s.h, s.client, {
        method: "POST",
        path: PATH,
        query: `call=${options.call ?? callId}&at=${at}&width=1080&height=1920&scale=0.5&covered=0,0,1080,60`,
        body: options.body ?? jpeg(String(at)),
        contentType: options.type ?? "image/jpeg",
      }),
    );
  const say = async (from: number, text: string) => {
    phone.tell({ type: "mic", at: from + 2000 });
    phone.tell({ type: "heard", from, to: from + 1900, text, final: true });
    phone.tell({ type: "settled", through: from + 2000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    s.host.says({ type: "user.text", delta: text });
    s.host.says({ type: "user.text", final: true, text });
  };
  const results = () =>
    s.host.toFront.filter(({ role }) => role === "tool").map(({ text }) => text as string);
  return {
    s,
    phone,
    show,
    say,
    results,
    seen: models.seen,
    spent: models.spent,
    answeredBy: models.answeredBy,
  };
}

describe("[ADR-0401] showing Himawari something during a call, over the real device server", () => {
  it("answers from the newest picture, keeps only the words, and then says it can see nothing once closed", async () => {
    const { s, phone, show, say, results, seen, spent, answeredBy } = await showing(
      "one_look",
      () => "写着一天三次。",
    );
    expect((await show(1000)).statusCode).toBe(204);
    expect((await show(2000)).statusCode).toBe(204);

    await say(0, "这个药一天几次");
    await until("the answer", () => results().length === 1);

    expect(results()).toEqual(["result done\n写着一天三次。"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.system).toContain("第一句就是答案");
    expect(seen[0]?.pictures.map((picture) => picture.includes(`${MARK}:2000`))).toEqual([true]);
    expect(await s.messages()).toMatchObject([
      { role: "owner", text: "这个药一天几次", runId: null },
      { role: "agent", text: "写着一天三次。", runId: null },
    ]);
    expect(s.wakes()).toBe(0);
    expect(spent).toMatchObject([
      {
        provider: "magpie",
        model: EYE,
        inputTokens: 900,
        outputTokens: 30,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ]);
    expect(answeredBy).toEqual([`${EYE} 200`]);
    const kept = filesUnder(s.h.stateRoot).filter((file) => {
      const bytes = readFileSync(file);
      return (
        bytes.includes(MARK) || bytes.includes(Buffer.from(MARK).toString("base64").slice(0, 40))
      );
    });
    expect(kept).toEqual([]);

    phone.tell({ type: "view", state: "closed" });
    await say(5000, "现在呢");
    await until("the main conversation to be asked", () => s.wakes() === 1);
    expect(seen).toHaveLength(1);
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("says it cannot answer yet when the question needs thought, instead of guessing", async () => {
    const { s, show, say, results } = await showing("needs_thought", () => "先拧左边那个。");
    await show(1000);
    await say(0, "先拧哪个");
    await until("the answer", () => results().length === 1);

    expect(results()[0]).toContain("答不准");
    expect(results()[0]).not.toContain("先拧左边");
    expect(s.wakes()).toBe(0);
  }, 40_000);

  it("gives the main conversation an errand together with what was on the picture", async () => {
    const { s, show, say } = await showing("needs_work", (system) =>
      system.includes("办这件事的人看不到画面") ? "单子上写着周三下午两点，内科。" : "好，记下了。",
    );
    await show(1000);
    await say(0, "把这个记到日历里");
    await until("the main conversation to be asked", () => s.wakes() === 1);

    const [asked] = await s.messages();
    expect(asked).toMatchObject({ role: "owner", text: "把这个记到日历里" });
    const [speech] = await s.speech([asked?.id as string]);
    expect(JSON.parse((await s.h.readText(speech?.notesRef as string)) as string)).toEqual({
      alsoHeard: [],
      frontClaimed: null,
      seen: "单子上写着周三下午两点，内科。",
    });
  }, 40_000);

  it("tells the phone what to black out, and keeps the words nowhere", async () => {
    const { s } = await showing("one_look");
    const written = "tiger2024xq";
    const line = (text: string, y: number) => ({ text, x: 40, y, width: 400, height: 40 });
    const ask = (body: object) =>
      send(
        s.h,
        signedRequest(s.h, s.client, {
          method: "POST",
          path: `${PATH}/words`,
          body: Buffer.from(JSON.stringify(body)),
        }),
      );
    const picture = { width: 1000, height: 1400 };

    const found = await ask({
      ...picture,
      lines: [line("咖啡馆", 60), line("WiFi 密码", 200), line(written, 270)],
    });
    expect(found.statusCode).toBe(200);
    const { covered } = JSON.parse(found.body) as {
      covered: { x: number; y: number; width: number; height: number }[];
    };
    const hides = (y: number) =>
      covered.some((area) => area.x <= 40 && area.y <= y && area.y + area.height >= y + 40);
    expect([hides(60), hides(270)]).toEqual([false, true]);

    const plain = await ask({ ...picture, lines: [line("牛奶 1000ml", 60)] });
    expect(JSON.parse(plain.body)).toEqual({ covered: [] });
    expect((await ask({ ...picture })).statusCode).toBe(400);
    expect((await ask({ ...picture, lines: [{ text: "x" }] })).statusCode).toBe(400);
    expect(
      filesUnder(s.h.stateRoot).filter((file) => readFileSync(file).includes(written)),
    ).toEqual([]);
  }, 40_000);

  it("takes pictures only for the call that is live, only whole JPEGs, and only from a signed device", async () => {
    const { s, show, seen } = await showing("one_look");

    expect((await show(1, { call: randomUUID() })).statusCode).toBe(409);
    expect((await show(1, { body: Buffer.from("GIF89a") })).statusCode).toBe(415);
    expect((await show(1, { body: jpeg("cut").subarray(0, -2) })).statusCode).toBe(415);
    expect((await show(1, { type: "image/png" })).statusCode).toBe(415);
    expect((await show(1, { body: Buffer.alloc(1_100_000, 1) })).statusCode).toBe(413);
    const unsigned = await s.h.app.inject({
      method: "POST",
      url: `${PATH}?call=${randomUUID()}&at=1&width=1&height=1&scale=1`,
      headers: { host: new URL(s.h.origin).host, "content-type": "image/jpeg" },
      payload: jpeg("x"),
    });
    expect(unsigned.statusCode).toBe(401);
    expect(seen).toEqual([]);
  }, 40_000);
});
