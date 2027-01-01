import { existsSync } from "node:fs";
import path from "node:path";
import { fixedTimeZone } from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import {
  TOOL_RESULT_MESSAGES_NONE,
  TOOL_RESULT_MESSAGES_NOT_ALLOWED,
  TOOL_RESULT_MESSAGES_SWITCHED_OFF,
} from "@himawari-agent/prompt-catalog";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  type PerceptionToolResult,
  ProductionPerceptionTools,
} from "../../apps/agent-service/src/production-perception-tools.ts";
import { runtimeEnvironmentNotice } from "../../apps/agent-service/src/production-run-policy.ts";
import {
  type Harness,
  harness,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
} from "../fixtures/device-api-harness.ts";
import {
  addRun,
  atOffset,
  connectDevice,
  deviceGet,
  devicePost,
  ingest,
  perceptionScope,
  recordId,
  utterance,
} from "../fixtures/perception-test-client.ts";

const open: { readonly close: () => Promise<unknown> }[] = [];

afterEach(async () => {
  for (const { close } of open.splice(0).reverse()) await close();
  await removeDeviceHarnessDirectories();
});

const DAY_SECONDS = 86_400;
const PASSAGE = {
  chatId: "chat-1",
  group: true,
  name: "搬家小队",
  with: ["王子的房东"],
  lines: [{ at: "2026-11-02T10:02", from: "王子的房东", text: "周六下午三点到", hit: true }],
};

function message(
  h: Harness,
  text: string,
  options: { readonly daysAgo?: number; readonly sender?: string; readonly outgoing?: true } = {},
) {
  return {
    id: recordId(),
    type: "message.text",
    captureSource: "system_api",
    occurredAt: atOffset(h, -(options.daysAgo ?? 0) * DAY_SECONDS - 60),
    confidence: 1000,
    text,
    evidence: {
      service: "imessage",
      direction: options.outgoing ? "outgoing" : "incoming",
      ...(options.outgoing ? {} : { sender: options.sender ?? "+819012345678" }),
    },
  };
}

function product<T>(h: Harness, read: (database: Database.Database) => T): T {
  const database = new Database(path.join(h.stateRoot, "product.sqlite"), { readonly: true });
  try {
    return read(database);
  } finally {
    database.close();
  }
}

async function setup() {
  const h = await harness();
  open.push({ close: () => h.repository.close() });
  const client = await pairAndConfirm(h, "Andy Mac", "mac");
  await devicePost(h, client, "actions/supported", { actions: ["messages.find"] });
  await addRun(h, "run-1");
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: h.repository.perception(),
    devices: (scope) => h.repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => h.clock.now(),
  });
  let calls = 0;
  const find = async (args: Record<string, unknown> = {}) => {
    const { value } = (await tools.run(
      {
        runId: createRunId("run-1"),
        toolCallId: `call:${++calls}`,
        capabilityRef: "device.action",
        arguments: { action: "messages.find", arguments: args } as never,
        dataClassification: "private",
      },
      {
        authorize: async () => undefined,
        holdInTrial: async () => undefined,
        markExternalContent: () => h.externalContent.mark(createRunId("run-1"), "perception_read"),
        saveFile: async () => "",
        keepPicture: async () => ({ card: "" }),
        readFile: async () => new Uint8Array(),
      },
    )) as PerceptionToolResult & { value: Record<string, unknown> };
    return value;
  };
  const answers = async (respond: Parameters<typeof connectDevice>[2]) =>
    open.push(await connectDevice(h, client, respond));
  return { h, client, find, answers };
}

type Recent = {
  readonly messages: readonly { readonly text: string; readonly from?: string }[];
  readonly truncated: boolean;
  readonly peopleNotMatched?: readonly string[];
};

describe("[MESSAGES] 信息留在 Mac 上，要用时当场去找", () => {
  it("每轮的运行环境说明都提醒：答案可能在短信里时先去找", () => {
    expect(runtimeEnvironmentNotice({ coding: false, workspaceRoot: null })).toMatch(
      /有 messages\.find 就先去找/u,
    );
  });

  it("Mac 找到的几句原样带回，并记成外人写的内容", async () => {
    const { h, find, answers } = await setup();
    const delivered: Record<string, unknown>[] = [];
    await answers((delivery) => {
      delivered.push(delivery);
      return {
        outcome: "succeeded",
        readBack: true,
        evidence: { done: { passages: [PASSAGE], found: 1, truncated: false } },
      };
    });
    const value = await find({ words: ["三点"], people: ["房东"] });
    expect(delivered[0]).toMatchObject({
      action: "messages.find",
      arguments: { words: ["三点"], people: ["房东"] },
    });
    expect(value).toMatchObject({ done: true, evidence: { done: { passages: [PASSAGE] } } });
    expect(await h.externalContent.read(createRunId("run-1"))).toMatchObject([
      { origin: "perception_read" },
    ]);
  });

  it.each([
    [{ passages: [], found: 0, truncated: false }, TOOL_RESULT_MESSAGES_NONE.text],
    [
      { passages: [], found: 0, truncated: false, searchedBackTo: "2026-03-01T08:00" },
      "从新到旧查到 2026-03-01T08:00 为止",
    ],
  ])("没找到时分清是都查过了，还是只查了一部分", async (done, said) => {
    const { find, answers } = await setup();
    await answers(() => ({
      outcome: "succeeded",
      readBack: true,
      evidence: { done },
    }));
    const { note } = await find({ words: ["滑雪"] });
    expect(note).toContain(said);
    if ("searchedBackTo" in done) expect(note).not.toContain(TOOL_RESULT_MESSAGES_NONE.text);
  });

  it.each([
    ["MESSAGES_SWITCHED_OFF", "switched_off", TOOL_RESULT_MESSAGES_SWITCHED_OFF.text],
    ["MESSAGES_NOT_ALLOWED", "mac_unreadable", TOOL_RESULT_MESSAGES_NOT_ALLOWED.text],
  ])("%s 时说清原因，不拿服务器上的旧信息顶替", async (reason, state, note) => {
    const { h, client, find, answers } = await setup();
    await ingest(h, client, [message(h, "开关关掉以前的一条")]);
    await answers(() => ({ outcome: "failed", readBack: false, reason }));
    expect(await find()).toEqual({ done: false, state, device: client.deviceId, reason, note });
  });

  it("Mac 睡着时改查服务器上最近 30 天的，按字和号码筛，并说清只找了这些", async () => {
    const { h, client, find } = await setup();
    await ingest(h, client, [
      message(h, "周六三点搬家", { daysAgo: 3 }),
      message(h, "快递到了", { daysAgo: 2, sender: "Yamato" }),
      message(h, "三点见", { daysAgo: 1, outgoing: true }),
      message(h, "三点改四点", { sender: "+818011112222" }),
    ]);
    const byWord = await find({ words: ["三 点"] });
    expect(byWord).toMatchObject({ done: false, state: "mac_unreadable" });
    expect(byWord["note"]).toContain("最近 30 天");
    expect((byWord["recent"] as Recent).messages.map(({ text }) => text)).toEqual([
      "三点改四点",
      "三点见",
      "周六三点搬家",
    ]);
    const byPerson = (await find({ people: ["090-1234-5678"] }))["recent"] as Recent;
    expect(byPerson.messages.map(({ text }) => text)).toEqual(["周六三点搬家"]);
    const byName = (await find({ people: ["房东"] }))["recent"] as Recent;
    expect(byName.peopleNotMatched).toEqual(["房东"]);
    expect(((await find({ words: ["滑雪"] }))["recent"] as Recent).messages).toEqual([]);
  });

  it("用户说等 Mac 醒来接着找时排着，不拿最近的顶替；Mac 一天后连上就去找", async () => {
    const { h, client, find, answers } = await setup();
    await ingest(h, client, [message(h, "最近的一条")]);
    const waiting = await find({ words: ["押金"], waitForMac: true });
    expect(waiting).toMatchObject({ done: false, state: "queued" });
    expect(waiting).not.toHaveProperty("recent");
    expect(h.actions.openRequests).toHaveLength(1);
    h.clock.advance(DAY_SECONDS * 1000);
    await answers(() => ({
      outcome: "succeeded",
      readBack: true,
      evidence: { done: { passages: [PASSAGE], found: 1, truncated: false } },
    }));
    await expect.poll(() => h.actions.lateReads.length).toBe(1);
  });

  it("[reverse] 没说要等时，Mac 晚到的结果不会再自己冒出来", async () => {
    const { h, find, answers } = await setup();
    await find({ words: ["押金"] });
    expect(h.actions.openRequests).toEqual([]);
    const delivered: unknown[] = [];
    await answers((delivery) => {
      delivered.push(delivery);
      return {
        outcome: "succeeded",
        readBack: true,
        evidence: { done: { passages: [], found: 0 } },
      };
    });
    await expect.poll(() => delivered.length).toBe(1);
    expect(h.actions.lateReads).toEqual([]);
  });

  it("最近的信息太多时先给最新的，并说没放完", async () => {
    const { h, client, find } = await setup();
    h.perceptionConfiguration.current = {
      ...h.perceptionConfiguration.current,
      readMaximumRecords: 2,
    };
    await ingest(h, client, [
      message(h, "一", { daysAgo: 3 }),
      message(h, "二", { daysAgo: 2 }),
      message(h, "三", { daysAgo: 1 }),
    ]);
    const recent = (await find())["recent"] as Recent;
    expect(recent.messages.map(({ text }) => text)).toEqual(["三", "二"]);
    expect(recent.truncated).toBe(true);
  });

  it("服务器上的信息满 30 天连正文一起删掉，没到的和说过的话都留着", async () => {
    const { h, client } = await setup();
    const old = message(h, "三十一天前的约定", { daysAgo: 20 });
    const recent = message(h, "十五天后还在", { daysAgo: 4 });
    const speech = utterance(h, "说过的话", { seconds: -20 * DAY_SECONDS });
    await ingest(h, client, [old, recent, speech]);
    const contentOf = (id: string) =>
      product(
        h,
        (database) =>
          database
            .prepare(
              `SELECT p.ref, p.ciphertext_path AS file FROM perception_records r
                 JOIN payloads p ON p.ref = r.content_ref WHERE r.id = ?`,
            )
            .get(id) as { ref: string; file: string | null },
      );
    const content = contentOf(old.id);
    h.clock.advance(11 * DAY_SECONDS * 1000);
    expect((await h.perception.prune(perceptionScope)).records).toBe(1);
    const store = h.repository.perception();
    const ids = [old.id, recent.id, speech.id];
    expect([...(await store.knownRecordIds({ ...perceptionScope, ids }))].sort()).toEqual(
      [recent.id, speech.id].sort(),
    );
    expect(
      product(h, (database) =>
        database.prepare("SELECT ref FROM payloads WHERE ref = ?").get(content.ref),
      ),
    ).toBeUndefined();
    if (content.file !== null) expect(existsSync(content.file)).toBe(false);
    expect(await h.repository.perception().openDeletions(perceptionScope)).toEqual([]);
    expect((await h.perception.prune(perceptionScope)).records).toBe(0);
    expect(
      product(h, (database) =>
        database.prepare("SELECT COUNT(*) AS count FROM perception_deletions").get(),
      ),
    ).toEqual({ count: 0 });
  });

  it("Mac 报上来的信息开关和文件夹，手机上看得到；这台 Mac 移除后就没有了", async () => {
    const { h, client: mac } = await setup();
    const phone = await pairAndConfirm(h, "Andy iPhone", "iphone");
    const seen = async () => {
      const response = await deviceGet(h, phone, "devices/sources");
      expect(response.status).toBe(200);
      return response.body;
    };
    expect(await seen()).toEqual({ devices: [], messagesKept: { days: 30, any: false } });
    await ingest(h, mac, [message(h, "刚来的一条")]);
    const folders = [
      { name: "工作", canChange: false },
      { name: "下载", canChange: true },
    ];
    for (const messages of ["on", "not_allowed", "off"]) {
      const sources = { messages, folders };
      expect((await devicePost(h, mac, "devices/sources", sources)).status).toBe(200);
      expect(await seen()).toEqual({
        devices: [{ deviceId: mac.deviceId, name: "Andy Mac", sources }],
        messagesKept: { days: 30, any: true },
      });
    }
    const device = await h.repository.pairedDevices().readDevice(mac.deviceId);
    await h.repository.pairedDevices().revokeDevice({
      ...perceptionScope,
      deviceId: mac.deviceId,
      expectedRevision: device?.revision as number,
      now: h.clock.now(),
    });
    expect((await seen())["devices"]).toEqual([]);
  });

  it.each([
    [{ messages: "maybe", folders: [] }],
    [{ messages: "on" }],
    [{ messages: "on", folders: [{ name: " ", canChange: true }] }],
    [{ messages: "on", folders: [{ name: "工作", canChange: "yes" }] }],
    [{ messages: "on", folders: [{ name: "工作", canChange: true, path: "/Users/andy" }] }],
    [{ messages: "on", folders: [], more: 1 }],
  ])("[reverse] 报上来的样子不对就不收 %#", async (body) => {
    const { h, client } = await setup();
    expect((await devicePost(h, client, "devices/sources", body)).status).toBe(400);
  });
});
