import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone } from "@himawari-agent/application";
import type { ModelRequestPart } from "@himawari-agent/application/model-usage";
import {
  type DeveloperBlock,
  type DeveloperScreen,
  type DeveloperScreenName,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  releaseHistoryReader,
} from "../src/production-developer-control.js";
import {
  modelRequestTextReader,
  ProductionModelRequestTexts,
} from "../src/production-model-request-texts.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const NOW = "2026-12-14T03:00:00.000Z";
const T0 = Date.parse("2026-12-14T01:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const FIRST = "run:first";
const SECOND = "run:second";
const BEFORE_TIME = "现在是 2026-12-14 10:00:00，东京晴";
const AFTER_TIME = "现在是 2026-12-14 10:02:00，东京晴";

interface Text {
  readonly section: ModelRequestPart["section"];
  readonly kind: string;
  readonly name: string;
  readonly text: string;
}

const prefix = (time: string): Text[] => [
  { section: "tools", kind: "tool", name: "web_search", text: '{"name":"web_search"}'.repeat(40) },
  { section: "system", kind: "section", name: "你是谁", text: "# 你是谁\n你是 Himawari。" },
  { section: "history", kind: "owner", name: "owner-message", text: "周末想出去走走" },
  { section: "material", kind: "time", name: "time", text: time },
  { section: "message", kind: "owner", name: "owner-message", text: "明天适合去镰仓吗？" },
];

function shapeDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function parts(texts: readonly Text[]): ModelRequestPart[] {
  return texts.map((entry) => ({
    section: entry.section,
    kind: entry.kind,
    name: entry.name,
    weight: entry.text.length,
    digest: createHash("sha256").update(entry.text).digest("hex").slice(0, 32),
  }));
}

function seed(database: ReturnType<typeof openQualifiedDatabase>): void {
  const run = (id: string, status: string, ms: number) => {
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES (?, 'o', 'a', 'th', ?, 'user_message', ?, 'payload', 'proof', ?)`,
      )
      .run(`t-${id}`, `k-${id}`, `s-${id}`, at(ms));
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', 'th', 'session', ?, 0, ?, ?, ?)`,
      )
      .run(id, `t-${id}`, status, at(ms), at(ms + 30_000));
    database
      .prepare(
        `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
           data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
         VALUES ('o', 'a', ?, 'run', ?, 'private', 0, 0, 'active', 0)`,
      )
      .run(`run:${id}`, id);
  };
  run(FIRST, "completed", 0);
  run(SECOND, "failed", 120_000);
  const invocation = (runId: string, id: string, start: number, cost: number) => {
    database
      .prepare(
        `INSERT INTO model_invocation_identities (owner_id, agent_id, run_id, logical_slot,
           sequence, invocation_id, model_ref, provider, model, data_classification, source,
           ordinal, pricing_input, pricing_output, pricing_cache_read, pricing_cache_write,
           pricing_fingerprint, estimated_cost_micros, budget_account_id, budget_operation_key,
           authority_lease_id, authority_deployment_id, authority_epoch, authority_fencing_token,
           execution_lease_id, execution_expected_lease_revision, execution_authority_lease_id,
           execution_authority_fencing_token, execution_deployment_id, execution_authority_epoch,
           execution_fencing_token, execution_consumer_id, status, reserved_at, started_at,
           observed_at, settled_at, actual_cost_micros, reason_code)
         VALUES ('o', 'a', @runId, 'slot', @sequence, @id, 'deepseek-primary', 'opencode',
           'deepseek', 'private', 'agent-stream', 1, 2, 4, 1, 2, 'f', 10, @account, @id, 'lease',
           'deployment', 1, 1, 'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', 'settled',
           @start, @start, NULL, @end, @cost, NULL)`,
      )
      .run({
        runId,
        sequence: start,
        id,
        account: `run:${runId}`,
        start: at(start),
        end: at(start + 2_000),
        cost,
      });
    database
      .prepare(
        `INSERT INTO model_budget_allocations (owner_id, agent_id, account_id, operation_key,
           model_ref, data_classification, estimated_cost_micros, actual_cost_micros, status,
           reserved_at, settled_at, observed_at, reason_code)
         VALUES ('o', 'a', ?, ?, 'deepseek-primary', 'private', ?, ?, 'settled', ?, ?, NULL, NULL)`,
      )
      .run(`run:${runId}`, id, cost, cost, at(start), at(start + 2_000));
  };
  invocation(FIRST, "a1", 1_000, 30_000);
  invocation(SECOND, "b1", 121_000, 40_000);
  invocation(SECOND, "b2", 130_000, 20_000);
  const tool = (
    runId: string,
    id: string,
    name: string,
    outcome: string,
    ms: number | null,
    errorCode: string | null = null,
  ) =>
    database
      .prepare(
        `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool,
           outcome, error_code, duration_ms, occurred_at)
         VALUES ('o', 'a', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(runId, id, name, outcome, errorCode, ms, at(10_000));
  tool(FIRST, "c1", "web_search", "succeeded", 400);
  tool(FIRST, "c2", "bash", "succeeded", 6_000);
  tool(SECOND, "c3", "web_search", "failed", 800, "BROWSER_NAVIGATION_FAILED");
  tool(SECOND, "c4", "bash", "not_dispatched", null, "TOOL_REJECTED_BEFORE_RUN");
  database
    .prepare(
      "INSERT INTO owner_run_stops (owner_id, agent_id, run_id, stopped_at) VALUES ('o', 'a', ?, ?)",
    )
    .run(FIRST, at(20_000));
  database
    .prepare(
      `INSERT OR REPLACE INTO developer_recording_starts (metric, started_at)
       VALUES ('owner_stops', ?), ('tool_calls', ?)`,
    )
    .run(at(-86_400_000), at(-86_400_000));
}

async function developer(steps: readonly Text[] = []) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-cost-"));
  directories.push(stateRoot);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seed(database);
  } finally {
    database.close();
  }
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "developer-kek@v1": new Uint8Array(32).fill(5) }),
    activeKey: { keyRef: "developer-kek", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const ownerId = "o" as never;
  const agentId = "a" as never;
  const payloads = repository.payloadStore(ownerId, agentId);
  const texts = new ProductionModelRequestTexts({
    ownerId,
    agentId,
    index: repository.modelRequestTexts(),
    payloads,
    protector,
    clock: { now: () => NOW },
    retentionDays: 30,
  });
  const record = async (
    runId: string,
    invocationId: string,
    sent: readonly Text[],
    input: number,
    cacheRead: number,
    ms: number,
    messages: readonly string[],
  ) => {
    await repository.modelUsage().record({
      ownerId,
      agentId,
      runId: runId as never,
      invocationId,
      purpose: "chat",
      source: "agent-stream",
      provider: "opencode",
      model: "deepseek",
      inputTokens: input,
      outputTokens: 100,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      cacheReported: true,
      occurredAt: at(ms),
      firstChunkAt: at(ms),
      requestParts: parts(sent),
      requestShape: {
        system: shapeDigest("system"),
        tools: shapeDigest("tools"),
        settings: shapeDigest("settings"),
        messages: messages.map(shapeDigest),
        compactionSummaryAt: null,
      },
    });
    await texts.keep({
      ownerId,
      agentId,
      seenAt: at(ms),
      texts: parts(sent).map((part, index) => ({
        digest: part.digest,
        text: sent[index]?.text ?? "",
      })),
    });
  };
  await record(FIRST, "a1", prefix(BEFORE_TIME), 10_000, 0, 2_000, ["m1"]);
  await record(SECOND, "b1", prefix(AFTER_TIME), 12_000, 0, 122_000, ["m1-changed", "m2"]);
  await record(SECOND, "b2", [...prefix(AFTER_TIME), ...steps], 12_500, 12_000, 131_000, [
    "m1-changed",
    "m2",
    "m3",
  ]);
  const releases = path.join(stateRoot, "releases");
  await mkdir(releases);
  const control = new ProductionDeveloperControl({
    ownerId: "o",
    agentId: "a",
    timeZone: fixedTimeZone("Asia/Tokyo"),
    metrics: repository.developerMetrics(),
    releaseHistory: releaseHistoryReader(releases, fixedTimeZone("Asia/Tokyo")),
    evalRounds: evalRoundsReader(path.join(stateRoot, "evals", "rounds.jsonl")),
    clock: { now: () => NOW },
    dailySpendBudgetMicros: 5_000_000,
    requestText: modelRequestTextReader({
      ownerId,
      agentId,
      index: repository.modelRequestTexts(),
      payloads,
      protector,
    }),
    contextLimits: contextLimitsOf([
      { provider: "opencode", model: "deepseek", contextWindow: 131_072 },
    ]),
  });
  const read = async (screen: DeveloperScreenName, target: string | null = null) => {
    const snapshot = await control.query(
      gatewayV2MessageSchema.parse({
        schemaVersion: "gateway.v2",
        kind: "query",
        type: "developer.screen.read",
        messageId: "message-developer",
        correlationId: "correlation-developer",
        causationId: null,
        dataClassification: "private",
        risk: "low",
        authorizationRef: null,
        scope: { ownerId: "o", agentId: "a" },
        authority: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
        actor: { actorType: "owner", actorId: "o" },
        payload: { screen, target, from: null, to: null },
      }) as never,
    );
    expect(gatewayV2MessageSchema.parse(snapshot)).toEqual(snapshot);
    if (snapshot.type !== "developer.screen.snapshot") throw new Error(snapshot.type);
    return snapshot.payload as DeveloperScreen;
  };
  return { read, close: () => repository.close() };
}

function blocks<K extends DeveloperBlock["kind"]>(
  screen: DeveloperScreen,
  kind: K,
): Extract<DeveloperBlock, { kind: K }>[] {
  return screen.blocks.filter((entry) => entry.kind === kind) as Extract<
    DeveloperBlock,
    { kind: K }
  >[];
}

const rowsOf = (screen: DeveloperScreen, nth: number) =>
  (blocks(screen, "card")[nth]?.rows ?? []).map((entry) => [
    entry.title,
    entry.detail,
    entry.value,
    entry.valueTone,
    entry.open?.screen ?? null,
  ]);

describe("[ADR-0327] developer cache, context, tools, quality and money screens", () => {
  it("lists each call behind one tool error code with the first line the tool returned and opens that step", async () => {
    const { read, close } = await developer([
      { section: "steps", kind: "tool_call", name: "web_search", text: '{"query":"x.com"}' },
      {
        section: "steps",
        kind: "tool_result",
        name: "web_search",
        text: "\nnet::ERR_HTTP_RESPONSE_CODE_FAILURE at https://x.com/\n第二行不显示",
      },
    ]);
    try {
      const reason = await read("toolerror", "failed|BROWSER_NAVIGATION_FAILED");
      expect(reason.title).toBe("BROWSER_NAVIGATION_FAILED");
      expect(blocks(reason, "headline")[0]?.items).toEqual([
        {
          value: "1 次",
          valueTone: "ink",
          label: "执行出错",
          sub: "工具动手了，没成功",
          subTone: "sub",
        },
      ]);
      expect(rowsOf(reason, 0)).toEqual([
        [
          "12-14 10:00:10 · web_search",
          "net::ERR_HTTP_RESPONSE_CODE_FAILURE at https://x.com/",
          null,
          "ink",
          "step",
        ],
      ]);
      expect(blocks(reason, "card")[0]?.rows[0]?.open?.target).toMatch(/^run:second\|\d+$/u);
      const blocked = await read("toolerror", "not_dispatched|TOOL_REJECTED_BEFORE_RUN");
      expect(rowsOf(blocked, 0)).toEqual([
        ["12-14 10:00:10 · bash", "报错原文只留 30 天，已经删了或没记下", null, "ink", "step"],
      ]);
      const other = await read("toolerror", "failed|TOOL_REJECTED_BEFORE_RUN");
      expect(rowsOf(other, 0)).toEqual([["这段时间没有", null, null, "ink", null]]);
    } finally {
      await close();
    }
  });

  it("[ADR-0339] splits missed tokens by cause, prices them at write minus read and says the retention was not reported", async () => {
    const { read, close } = await developer();
    try {
      const cache = await read("cache");
      expect(
        blocks(cache, "headline")[0]?.items.map((item) => [item.value, item.valueTone]),
      ).toEqual([
        ["35%", "red"],
        ["$0.01", "red"],
      ]);
      expect(rowsOf(cache, 0)).toEqual([
        ["缓存能留多久", "deepseek · 没公布，没有保活", "没公布", "ink", null],
        ["隔不到 5 分钟", null, "1 / 2 次读到", "sub", null],
      ]);
      expect(rowsOf(cache, 1)).toEqual([
        ["缓存过期", "0 次 · 内容没变，缓存没留住", "$0.00", "ink", null],
        ["发过的内容被改写", "1 次 · 清理旧工具结果、压缩之后", "$0.01", "red", "miss"],
        ["换了模型、工具、系统提示或设置", "0 次 · 缓存按模型和开头各算各的", "$0.00", "ink", null],
        ["压缩请求没读到缓存", "0 次 · 压缩对话时的总结请求", "$0.00", "ink", null],
        ["第一次发的新内容", "追加在末尾，本来就没法命中", "$0.01", "ink", null],
      ]);
      expect(blocks(cache, "section").map((section) => section.title)).toEqual([
        "没命中的钱花在哪",
      ]);
      expect(rowsOf(cache, 2)).toEqual([
        ["发给模型的内容装了什么", null, "1.1 万", "ink", "context"],
      ]);
      const rewritten = cache.blocks
        .flatMap((block) => (block.kind === "card" ? block.rows : []))
        .find((entry) => entry.title === "发过的内容被改写");
      expect(rewritten?.open).toEqual({ screen: "miss", target: "rewritten" });
      const miss = await read("miss", "rewritten");
      expect(miss.title).toBe("发过的内容被改写");
      expect(blocks(miss, "headline")[0]?.items[0]).toMatchObject({
        value: "$0.01",
        label: "发过的内容被改写",
        sub: "1 次调用 · 重算 1 万 token",
      });
      expect(rowsOf(miss, 0)).toEqual([
        [
          "12-14 10:02 · 重算 1 万",
          "离上一次 2.0 分钟 · 以前的对话变了 · deepseek",
          "$0.01",
          "ink",
          "misscall",
        ],
      ]);
      expect(blocks(miss, "card")[0]?.rows[0]?.open).toEqual({
        screen: "misscall",
        target: `${SECOND}|b1|${FIRST}|a1`,
      });
      const fresh = await read("miss", "new");
      expect(fresh.title).toBe("可以避免的重算");
      expect(blocks(fresh, "card")[0]?.rows).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("shows where one missed call first differs from the call before it and marks the changed characters", async () => {
    const { read, close } = await developer();
    try {
      const call = await read("misscall", `${SECOND}|b1|${FIRST}|a1`);
      expect(call.range).toBeNull();
      expect(blocks(call, "pairs").map((pairs) => pairs.pairs.map((pair) => pair.value))).toEqual([
        ["12-14 10:02:01", "deepseek", "1.2 万 token", "0"],
        ["12-14 10:00:01 · 2.0 分钟前", "deepseek", "1 万 token", "0%"],
      ]);
      expect(rowsOf(call, 0)).toEqual([
        ["工具定义", null, "一样", "sub", null],
        ["系统提示", null, "一样", "sub", null],
        ["以前的对话", null, "一样", "sub", null],
        ["这一轮附上的资料第 1 项 · 时间", null, "变了", "red", null],
        ["之后的 1 项", null, "跟着重算", "sub", null],
      ]);
      expect(blocks(call, "text")).toEqual([
        {
          kind: "text",
          label: "上一次",
          body: BEFORE_TIME,
          style: "mono",
          mark: { start: 19, length: 1 },
        },
        {
          kind: "text",
          label: "这一次",
          body: AFTER_TIME,
          style: "mono",
          mark: { start: 19, length: 1 },
        },
      ]);
      expect(rowsOf(call, 1)).toEqual([["这一轮的瀑布图", null, null, "ink", "run"]]);
      const gone = await read("misscall", `${SECOND}|nothing`);
      expect(rowsOf(gone, 0)).toEqual([["找不到这次调用的记录", null, null, "ink", null]]);
    } finally {
      await close();
    }
  });

  it("measures what each run sent first, opens the newest run's context and lists the biggest runs", async () => {
    const { read, close } = await developer();
    try {
      const sent = await read("context");
      expect(blocks(sent, "headline")[0]?.items[0]).toMatchObject({
        value: "1.1 万",
        sub: "最大一轮 1.2 万",
      });
      const panel = blocks(sent, "context")[0];
      expect(panel?.parts.map((part) => part.name)).toEqual([
        "工具定义",
        "系统提示",
        "以前的对话",
        "这一轮附上的资料",
        "这一轮说的话",
      ]);
      expect(panel?.parts[3]?.items[0]?.open?.target).toMatch(/^run:second\|/u);
      expect(rowsOf(sent, 0).map((entry) => [entry[0], entry[2], entry[4]])).toEqual([
        ["12-14 10:02 对话", "1.2 万", "run"],
        ["12-14 10:00 对话", "1 万", "run"],
      ]);
    } finally {
      await close();
    }
  });

  it("counts tool errors per tool, lists halted runs and splits the money by trigger, run and model", async () => {
    const { read, close } = await developer();
    try {
      const tools = await read("tools");
      expect(
        blocks(tools, "headline")[0]?.items.map((item) => [item.value, item.label, item.sub]),
      ).toEqual([
        ["1 次", "执行出错", "工具动手了，没成功"],
        ["1 次", "被拦下", "没动手就被拒绝"],
      ]);
      expect(blocks(tools, "section").map((section) => section.title)).toEqual([
        "按工具 · 共 4 次",
        "执行出错的原因",
        "被拦下的原因",
      ]);
      expect(rowsOf(tools, 0).map((entry) => entry.slice(0, 3))).toEqual([
        ["bash", "2 次 · 一般 6.0 秒", "被拦下 1"],
        ["web_search", "2 次 · 一般 0.6 秒", "执行出错 1"],
      ]);
      expect(rowsOf(tools, 1)).toEqual([
        ["BROWSER_NAVIGATION_FAILED", "web_search · 最近 12-14 10:00", "1 次", "ink", "toolerror"],
      ]);
      expect(rowsOf(tools, 2)).toEqual([
        ["TOOL_REJECTED_BEFORE_RUN", "bash · 最近 12-14 10:00", "1 次", "ink", "toolerror"],
      ]);
      expect(blocks(tools, "card")[2]?.rows[0]?.open?.target).toBe(
        "not_dispatched|TOOL_REJECTED_BEFORE_RUN",
      );
      const quality = await read("quality");
      expect(blocks(quality, "headline")[0]?.items[0]?.value).toBe("1 / 2 轮");
      expect(rowsOf(quality, 0).map((entry) => entry[4])).toEqual(["run"]);
      const money = await read("money");
      expect(blocks(money, "budget")[0]).toMatchObject({ days: 31, capMicros: 155_000_000 });
      expect(rowsOf(money, 0).map((entry) => [entry[0], entry[2]])).toEqual([
        ["一共", "$0.09"],
        ["每轮平均", "$0.045"],
      ]);
      expect(rowsOf(money, 1).map((entry) => [entry[0], entry[2]])).toEqual([
        ["输入", "2.3 万"],
        ["缓存输入", "1.2 万"],
        ["输出", "300"],
      ]);
      expect(rowsOf(money, 2).map((entry) => [entry[0], entry[2]])).toEqual([
        ["你发起的对话", "$0.09"],
        ["收件箱和定时自动跑的", "$0.00"],
      ]);
      expect(rowsOf(money, 3).map((entry) => [entry[2], entry[4]])).toEqual([
        ["$0.06", "run"],
        ["$0.03", "run"],
      ]);
      expect(rowsOf(money, 4).map((entry) => [entry[0], entry[2], entry[4]])).toEqual([
        ["缓存可以避免的重算", "$0.01", "cache"],
        ["失败的轮次花掉的", "$0.06", null],
      ]);
      expect(rowsOf(money, 5).map((entry) => [entry[0], entry[2]])).toEqual([
        ["deepseek-primary", "$0.09"],
      ]);
    } finally {
      await close();
    }
  });
});
