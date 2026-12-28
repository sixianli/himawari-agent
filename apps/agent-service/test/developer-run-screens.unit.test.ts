import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone } from "@himawari-agent/application";
import type { ModelRequestPart, ModelToolLoading } from "@himawari-agent/application/model-usage";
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
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILT_DEVELOPER_SCREENS,
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  payloadTextReader,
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
const RUN = "run:weather";
const T0 = Date.parse("2026-12-14T01:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

const QUESTION = "明天适合去镰仓吗？\n顺便记到日历";
const ANSWER = "明天晴，适合去。已经记到日历。";
const TOOL_ARGUMENTS = '{"query":"鎌倉 天気 明日"}';
const TOOL_RESULT = "鎌倉 明日 晴れ 最高 14℃";
const ENVIRONMENT = "[Himawari 运行环境说明]\n工作目录：/workspace\n".repeat(4);

interface Text {
  readonly section: ModelRequestPart["section"];
  readonly kind: string;
  readonly name: string;
  readonly text: string;
}

const PREFIX: readonly Text[] = [
  { section: "tools", kind: "tool", name: "web_search", text: '{"name":"web_search"}'.repeat(40) },
  {
    section: "system",
    kind: "section",
    name: "你是谁",
    text: "# 你是谁\n你是 Himawari。".repeat(30),
  },
  {
    section: "history",
    kind: "material",
    name: "time",
    text: "上一轮请求时间：2026-12-14 09:58",
  },
  {
    section: "history",
    kind: "material",
    name: "runtime-environment",
    text: ENVIRONMENT,
  },
  { section: "history", kind: "owner", name: "owner-message", text: "周末想出去走走" },
  { section: "history", kind: "assistant", name: "assistant", text: "想去哪里？" },
  { section: "material", kind: "time", name: "time", text: "现在是 2026-12-14 10:00" },
  { section: "message", kind: "owner", name: "owner-message", text: QUESTION },
];
const STEPS: readonly Text[] = [
  { section: "steps", kind: "tool_call", name: "web_search", text: TOOL_ARGUMENTS },
  { section: "steps", kind: "tool_result", name: "web_search", text: TOOL_RESULT },
];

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
  database
    .prepare(
      `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
         source_id, payload_ref, source_proof_ref, occurred_at)
       VALUES ('t-weather', 'o', 'a', 'th', 'k', 'user_message', 'question', 'question-ref',
         'proof', ?)`,
    )
    .run(at(0));
  database
    .prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
         status, created_at, updated_at)
       VALUES (?, 'o', 'a', 'th', 'session', 't-weather', 0, 'completed', ?, ?)`,
    )
    .run(RUN, at(0), at(10_000));
  const message = (id: string, sequence: number, role: string, ref: string, runId: string | null) =>
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
           content_ref, classification, committed_at, run_id)
         VALUES (?, 'o', 'a', 'th', 0, ?, ?, ?, 'private', ?, ?)`,
      )
      .run(id, sequence, role, ref, at(sequence), runId);
  message("question", 1, "owner", "question-ref", null);
  message("answer", 2, "agent", "answer-ref", RUN);
  database
    .prepare(
      `INSERT INTO run_first_text_observations (owner_id, agent_id, run_id, first_text_at)
       VALUES ('o', 'a', ?, ?)`,
    )
    .run(RUN, at(7_000));
  const event = (sequence: number, type: string, ms: number) =>
    database
      .prepare(
        `INSERT INTO trace_events (id, owner_id, agent_id, session_id, thread_id, run_id, sequence,
           event_type, classification, payload_ref, occurred_at, recorded_at)
         VALUES (?, 'o', 'a', 'session', 'th', ?, ?, ?, 'private', NULL, ?, ?)`,
      )
      .run(`e${sequence}`, RUN, sequence, type, at(ms), at(ms));
  event(1, "memory.query", 100);
  event(2, "memory.candidates", 500);
  event(3, "memory.selection", 600);
  event(4, "context.formed", 800);
  const invocation = (id: string, start: number, end: number, cost: number) =>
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
         VALUES ('o', 'a', @run, 'slot', @sequence, @id, 'm', 'opencode', 'deepseek', 'private',
           'agent-stream', 1, 1, 1, 1, 1, 'f', 10, 'account', @id, 'lease', 'deployment', 1, 1,
           'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', 'settled', @start, @start, NULL,
           @end, @cost, NULL)`,
      )
      .run({ run: RUN, sequence: id === "m1" ? 1 : 2, id, start: at(start), end: at(end), cost });
  invocation("m1", 1_000, 3_000, 600);
  invocation("m2", 6_000, 9_000, 700);
  database
    .prepare(
      `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool, outcome,
         duration_ms, occurred_at)
       VALUES ('o', 'a', ?, 'call-1', 'web_search', 'succeeded', 2500, ?)`,
    )
    .run(RUN, at(5_500));
  database
    .prepare(
      `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
         intent_ref, semantic_snapshot_hash, requested_at, decided_at)
       VALUES ('ap', 'o', 'a', ?, 0, 'approved', 'low', 'intent', 'hash', ?, ?)`,
    )
    .run(RUN, at(3_500), at(4_500));
}

interface Sent {
  readonly prefix: readonly Text[];
  readonly steps: readonly Text[];
  readonly toolLoading?: ModelToolLoading;
}

async function developer(
  before: (database: ReturnType<typeof openQualifiedDatabase>) => void = () => undefined,
  { prefix, steps, toolLoading }: Sent = { prefix: PREFIX, steps: STEPS },
) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-run-"));
  directories.push(stateRoot);
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seed(database);
    before(database);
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
  for (const [ref, text] of [
    ["question-ref", QUESTION],
    ["answer-ref", ANSWER],
  ] as const)
    await payloads.put(
      await protector.protect({
        ownerId,
        agentId,
        ref,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(text),
        createdAt: NOW,
      }),
    );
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
    invocationId: string,
    sent: readonly Text[],
    cacheRead: number,
    first: number,
  ) => {
    await repository.modelUsage().record({
      ownerId,
      agentId,
      runId: RUN as never,
      invocationId,
      purpose: "chat",
      source: "agent-stream",
      provider: "opencode",
      model: "deepseek",
      inputTokens: 10_000,
      outputTokens: 80,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      cacheReported: true,
      occurredAt: at(first + 500),
      firstChunkAt: at(first),
      requestParts: parts(sent),
      ...(toolLoading === undefined ? {} : { toolLoading }),
    });
    await texts.keep({
      ownerId,
      agentId,
      seenAt: at(first),
      texts: parts(sent).map((part, index) => ({
        digest: part.digest,
        text: sent[index]?.text ?? "",
      })),
    });
  };
  await record("m1", prefix, 9_000, 1_800);
  await record("m2", [...prefix, ...steps], 9_900, 7_000);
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
    question: payloadTextReader({ ownerId, agentId, payloads, protector }),
    requestText: modelRequestTextReader({
      ownerId,
      agentId,
      index: repository.modelRequestTexts(),
      payloads,
      protector,
    }),
    models: [],
    contextLimits: contextLimitsOf([
      { provider: "opencode", model: "deepseek", contextWindow: 131_072 },
    ]),
  });
  const read = async (screen: DeveloperScreenName, target: string | null) => {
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

function block<K extends DeveloperBlock["kind"]>(
  screen: DeveloperScreen,
  kind: K,
  nth = 0,
): Extract<DeveloperBlock, { kind: K }> {
  const found = screen.blocks.filter((entry) => entry.kind === kind)[nth];
  if (!found) throw new Error(`no ${kind} block`);
  return found as Extract<DeveloperBlock, { kind: K }>;
}

describe("[ADR-0327] developer run, step and text screens", () => {
  it("[ADR-0410-D3] says a subthread is still summarized at its own line", async () => {
    const { read, close } = await developer((database) => {
      database
        .prepare(
          `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
             opened_by_run_id, brief_ref, classification, status, title, created_at, updated_at)
           VALUES ('th', 'o', 'a', 'main', 'weather', 'open', 'run:parent', 'brief', 'private',
             'open', '查天气', ?, ?)`,
        )
        .run(at(0), at(0));
    });
    try {
      const context = block(await read("run", `${RUN}|sent|5`), "context");
      expect(context.total).toContain("/ 11.5 万");
      expect(context.lines[1]).toEqual({ key: "到这个数，自动压缩成摘要", value: "11.5 万" });
    } finally {
      await close();
    }
  });

  it("opens a run from the list and shows its question, answer, time split, waterfall, money and context", async () => {
    const { read, close } = await developer();
    try {
      const runs = await read("runs", "all");
      expect(block(runs, "card").rows[0]).toMatchObject({
        title: "明天适合去镰仓吗？",
        open: { screen: "run", target: RUN },
      });
      const run = await read("run", RUN);
      expect(run).toMatchObject({ title: "回你的一轮", range: null });
      expect(run.blocks.slice(0, 4)).toEqual([
        {
          kind: "text",
          label: "你说的 · 12-14 10:00",
          body: QUESTION,
          style: "answer",
          mark: null,
        },
        {
          kind: "verdict",
          judgement: "good",
          title: "7.0 秒开口，用了 1 次工具",
          detail: "一多半在等模型，花了不到 $0.01",
        },
        {
          kind: "picker",
          options: [
            { label: "过程", selected: true, open: { screen: "run", target: RUN } },
            {
              label: "发给模型的内容",
              selected: false,
              open: { screen: "run", target: `${RUN}|sent` },
            },
          ],
        },
        { kind: "text", label: "结果 · 完成", body: ANSWER, style: "answer", mark: null },
      ]);
      expect(block(run, "stack")).toMatchObject({
        head: { left: "用时 9.0 秒", right: "花费 $0.0013" },
        legend: [
          { swatch: "model", label: "模型 5.0 秒" },
          { swatch: "tool", label: "工具 1.5 秒" },
          { swatch: "prep", label: "准备 1.0 秒" },
        ],
        caption: "另外等你批准 1.0 秒，不算进用时",
      });
      expect(block(run, "pairs").pairs).toEqual([
        { key: "开始", value: "12-14 10:00:00", valueTone: "ink" },
        { key: "模型调用", value: "2 次 · 第 6.0 秒 开始出回答", valueTone: "ink" },
        { key: "版本", value: "版本没记下", valueTone: "ink" },
      ]);
      const waterfall = block(run, "waterfall");
      expect(
        waterfall.rows.map(({ name, sub, depth, label, open }) => ({
          name,
          sub,
          depth,
          label,
          open,
        })),
      ).toEqual([
        {
          name: "准备",
          sub: null,
          depth: 0,
          label: "1.0 秒",
          open: { screen: "step", target: `${RUN}|0` },
        },
        {
          name: "找记忆和以前的对话",
          sub: null,
          depth: 1,
          label: "400 毫秒",
          open: { screen: "step", target: `${RUN}|1` },
        },
        {
          name: "判断哪些用得上",
          sub: null,
          depth: 1,
          label: "100 毫秒",
          open: { screen: "step", target: `${RUN}|2` },
        },
        {
          name: "拼上下文",
          sub: null,
          depth: 1,
          label: "200 毫秒",
          open: { screen: "step", target: `${RUN}|3` },
        },
        {
          name: "模型 第 1 次",
          sub: "调用 web_search",
          depth: 0,
          label: "2.0 秒 · 1 万 token · 命中 90%",
          open: { screen: "step", target: `${RUN}|4` },
        },
        {
          name: "web_search",
          sub: null,
          depth: 0,
          label: "1.5 秒 · 等你 1.0 秒",
          open: { screen: "step", target: `${RUN}|5` },
        },
        {
          name: "模型 第 2 次",
          sub: "写回答",
          depth: 0,
          label: "3.0 秒 · 1 万 token · 命中 99%",
          open: { screen: "step", target: `${RUN}|6` },
        },
      ]);
      expect(waterfall.rows[5]?.bars.map((bar) => [bar.swatch, bar.hatched])).toEqual([
        ["tool", false],
        ["wait", true],
      ]);
      expect(waterfall.rows[4]?.marks).toHaveLength(1);
      expect(block(run, "pairs", 1).pairs.map((pair) => pair.value)).toEqual([
        "20,000 token",
        "95%",
        "1,100 token",
      ]);
      const sent = await read("run", `${RUN}|sent`);
      expect(
        block(sent, "card").rows.map(({ title, titleTone, value, open }) => [
          title,
          titleTone,
          value,
          open?.target,
        ]),
      ).toEqual([
        ["模型 第 1 次", "ink", "1 万", `${RUN}|sent|4`],
        ["模型 第 2 次", "sub", "1 万", `${RUN}|sent|6`],
      ]);
      expect(block(sent, "context").parts.map((part) => [part.name, part.mark])).toEqual([
        ["工具定义", "hit"],
        ["系统提示", "hit"],
        ["以前的对话", "partial"],
        ["这一轮附上的资料", "full"],
        ["这一轮说的话", "full"],
      ]);
      const context = block(await read("run", `${RUN}|sent|6`), "context");
      expect(context.parts.map((part) => [part.name, part.mark])).toEqual([
        ["工具定义", "hit"],
        ["系统提示", "hit"],
        ["以前的对话", "hit"],
        ["这一轮附上的资料", "hit"],
        ["这一轮说的话", "hit"],
        ["这一轮里前几步", "partial"],
      ]);
      expect(context.lines).toEqual([
        { key: "超过这个数，先清掉较早的工具结果", value: "3.8 万" },
        { key: "答完时到了这个数，在后台写摘要", value: "9.2 万" },
        { key: "这个对话上次压缩", value: "还没压缩过" },
      ]);
    } finally {
      await close();
    }
  });

  it("shows a tool step's input and output, a model step's reply and an item's original text", async () => {
    const { read, close } = await developer();
    try {
      const tool = await read("step", `${RUN}|5`);
      expect(tool.title).toBe("联网搜索");
      expect(block(tool, "pairs").pairs).toEqual([
        { key: "类型", value: "工具调用", valueTone: "ink" },
        { key: "开始于", value: "第 3.0 秒", valueTone: "ink" },
        { key: "用时", value: "1.5 秒", valueTone: "ink" },
        { key: "结果", value: "成功", valueTone: "ink" },
        { key: "另外等你批准", value: "1.0 秒", valueTone: "ink" },
      ]);
      expect(tool.blocks.filter((entry) => entry.kind !== "pairs")).toEqual([
        { kind: "section", title: "输入" },
        { kind: "text", label: null, body: TOOL_ARGUMENTS, style: "mono", mark: null },
        { kind: "section", title: "输出" },
        { kind: "text", label: null, body: TOOL_RESULT, style: "mono", mark: null },
      ]);
      const model = await read("step", `${RUN}|4`);
      expect(block(model, "pairs").pairs.map((pair) => `${pair.key}=${pair.value}`)).toEqual([
        "类型=模型调用",
        "开始于=第 1.0 秒",
        "用时=2.0 秒",
        "出第一个字=800 毫秒",
        "模型=deepseek",
        "输入 token=10,000",
        "其中缓存命中=9,000（90%）",
        "输出 token=80",
        "花费=$0.0006",
      ]);
      expect(model.blocks.at(-1)).toEqual({
        kind: "text",
        label: null,
        body: TOOL_ARGUMENTS,
        style: "mono",
        mark: null,
      });
      const answer = await read("step", `${RUN}|6`);
      expect(answer.blocks.at(-1)).toEqual({
        kind: "text",
        label: null,
        body: ANSWER,
        style: "mono",
        mark: null,
      });
      const prep = await read("step", `${RUN}|0`);
      expect(block(prep, "card").rows.map((entry) => [entry.title, entry.value])).toEqual([
        ["找记忆和以前的对话", "400 毫秒"],
        ["判断哪些用得上", "100 毫秒"],
        ["拼上下文", "200 毫秒"],
      ]);
      const item = block(model, "context").parts[4]?.items[0];
      expect(item?.name).toBe("你这一轮说的话");
      if (!item?.open?.target) throw new Error("item does not open");
      const text = await read("text", item.open.target);
      expect(text).toMatchObject({ title: "你这一轮说的话", range: null });
      expect(text.blocks).toEqual([
        { kind: "text", label: null, body: QUESTION, style: "mono", mark: null },
      ]);
    } finally {
      await close();
    }
  });

  it("splits the material earlier turns carried by kind, largest first, and opens each kind's text", async () => {
    const { read, close } = await developer();
    try {
      const model = await read("step", `${RUN}|4`);
      const history = block(model, "context").parts.find((part) => part.name === "以前的对话");
      expect(history?.items.map((item) => item.name)).toEqual([
        "以前各轮附的资料",
        "你说的话",
        "Himawari 回的话",
      ]);
      const materials = history?.items[0];
      expect(materials?.open).toBeNull();
      expect(materials?.items.map((item) => item.name)).toEqual(["运行环境说明", "时间"]);
      expect(materials?.items.reduce((sum, item) => sum + item.width, 0)).toBeCloseTo(1);
      expect(history?.items.find((item) => item.name === "你说的话")?.items).toEqual([]);
      const environment = materials?.items[0];
      if (!environment?.open?.target) throw new Error("a material kind does not open");
      const text = await read("text", environment.open.target);
      expect(text.title).toBe("运行环境说明");
      expect(text.blocks).toEqual([
        { kind: "text", label: null, body: ENVIRONMENT, style: "mono", mark: null },
      ]);
    } finally {
      await close();
    }
  });

  const definition = (name: string, size: number): Text => ({
    section: "tools",
    kind: "tool",
    name,
    text: `{"name":"${name}"}`.repeat(size),
  });
  const RESIDENT = [definition("web_search", 40), definition("tool_search", 10)];
  const CONVERSATION = PREFIX.filter(({ section }) => section !== "tools");
  const DEFERRED = [
    { name: "calendar_read", weight: 300 },
    { name: "browser_open", weight: 900 },
  ];
  const LAST_CALL = `${RUN}|sent|6`;
  const definitionsRow = (screen: DeveloperScreen) => {
    const row = block(screen, "context").parts.find((part) => part.name === "工具定义");
    if (!row) throw new Error("no tool definitions row");
    return row;
  };

  it("[ADR-0360] shows how many tools stay in the list, how many can be loaded and which ones, for a model that takes tools appended at the end", async () => {
    const appended: Text = {
      section: "steps",
      kind: "tool",
      name: "calendar_read",
      text: '{"name":"calendar_read"}'.repeat(12),
    };
    const { read, close } = await developer(undefined, {
      prefix: [...RESIDENT, definition("__pi_deferred_placeholder__", 1), ...CONVERSATION],
      steps: [...STEPS, appended],
      toolLoading: {
        opening: ["web_search", "tool_search"],
        deferred: DEFERRED,
        appended: true,
        reloads: 0,
      },
    });
    try {
      const run = await read("run", LAST_CALL);
      const tools = definitionsRow(run);
      expect(tools.count).toBe("常驻 2 个");
      expect(tools.facts).toEqual([
        { key: "加载方式", value: "追加在末尾" },
        { key: "这一代因加载重写过", value: "0 次" },
      ]);
      expect(tools.detail).toContain("开头的工具列表不动");
      expect(tools.items.map(({ name, detail }) => [name, detail])).toEqual([
        ["web_search", "30 天里 1 轮用过"],
        ["tool_search", "找工具，永远常驻"],
        ["给追加工具留的占位", "模型看不到"],
        ["可按需加载 2 个", "不占上下文"],
      ]);
      const deferred = tools.items.at(-1);
      expect(deferred).toMatchObject({ share: "0%", width: 0, mark: null, open: null });
      expect(deferred?.items.map(({ name, detail }) => [name, detail])).toEqual([
        ["browser_open", "30 天里 0 轮用过"],
        ["calendar_read", "30 天里 0 轮用过"],
      ]);
      const steps = block(run, "context").parts.find((part) => part.name === "这一轮里前几步");
      expect(steps?.items.map(({ name }) => name)).toContain("加载进来的工具 calendar_read");
    } finally {
      await close();
    }
  });

  it("[ADR-0360] for a model whose tool list has to be rewritten, the tools this generation loaded are counted apart and leave the loadable list", async () => {
    const { read, close } = await developer(undefined, {
      prefix: [...RESIDENT, definition("calendar_read", 12), ...CONVERSATION],
      steps: STEPS,
      toolLoading: {
        opening: ["web_search", "tool_search"],
        deferred: DEFERRED,
        appended: false,
        reloads: 1,
      },
    });
    try {
      const tools = definitionsRow(await read("run", LAST_CALL));
      expect(tools.count).toBe("常驻 2 个 + 这一代加载 1 个");
      expect(tools.facts).toEqual([
        { key: "加载方式", value: "并进列表" },
        { key: "这一代因加载重写过", value: "1 次" },
      ]);
      expect(tools.items.map(({ name, detail }) => [name, detail])).toEqual([
        ["web_search", "30 天里 1 轮用过"],
        ["tool_search", "找工具，永远常驻"],
        ["calendar_read", "这一代加载 · 30 天里 0 轮用过"],
        ["可按需加载 1 个", "不占上下文"],
      ]);
      expect(tools.items.at(-1)?.items.map(({ name }) => name)).toEqual(["browser_open"]);
    } finally {
      await close();
    }
  });

  it("[ADR-0360] REVERSE: a call recorded without tool loading only counts the tools it carried and claims nothing about loading", async () => {
    const { read, close } = await developer();
    try {
      const tools = definitionsRow(await read("run", LAST_CALL));
      expect(tools).toMatchObject({ count: "1 个", facts: [], detail: null });
      expect(tools.items.map(({ name }) => name)).toEqual(["web_search"]);
    } finally {
      await close();
    }
  });

  it("opens every row reachable from home, and every row leads to a page that is built", async () => {
    const { read, close } = await developer();
    try {
      const routes = (screen: DeveloperScreen) =>
        screen.blocks.flatMap((entry) => {
          if (entry.kind === "card")
            return entry.rows.flatMap((one) => (one.open ? [one.open] : []));
          if (entry.kind === "scatter")
            return entry.points.flatMap((point) => (point.row.open ? [point.row.open] : []));
          if (entry.kind === "picker") return entry.options.map((option) => option.open);
          if (entry.kind === "waterfall")
            return entry.rows.flatMap((one) => (one.open ? [one.open] : []));
          if (entry.kind === "context")
            return entry.parts.flatMap((part) =>
              part.items.flatMap((item) =>
                [item, ...item.items].flatMap((one) => (one.open ? [one.open] : [])),
              ),
            );
          return [];
        });
      const seen = new Set<string>();
      const queue = [{ screen: "home" as DeveloperScreenName, target: null as string | null }];
      const dangling: string[] = [];
      while (queue.length) {
        const next = queue.shift();
        if (!next) break;
        const key = `${next.screen}:${next.target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const screen = await read(next.screen, next.target);
        for (const route of routes(screen)) {
          if (BUILT_DEVELOPER_SCREENS.has(route.screen)) queue.push(route);
          else dangling.push(`${key} -> ${route.screen}`);
        }
      }
      expect(dangling).toEqual([]);
      expect(seen.size).toBeGreaterThan(10);
      expect([...seen].map((key) => key.split(":")[0])).toEqual(
        expect.arrayContaining(["home", "runs", "run", "step", "text"]),
      );
    } finally {
      await close();
    }
  }, 30_000);

  it("[ADR-0395] shows the wait for an earlier job on its own line, names that job, and counts only what follows as preparing", async () => {
    const { read, close } = await developer((database) => {
      database
        .prepare(
          `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
             source_id, payload_ref, source_proof_ref, occurred_at)
           VALUES ('t-report', 'o', 'a', 'th', 'k-report', 'user_message', 'question',
             'question-ref', 'proof', ?)`,
        )
        .run(at(-60_000));
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES ('run:report', 'o', 'a', 'th', 'session', 't-report', 0, 'running', ?, ?)`,
        )
        .run(at(-60_000), at(0));
      database
        .prepare(
          `INSERT INTO run_starts (run_id, owner_id, agent_id, waited_for_run_id, started_at)
           VALUES (?, 'o', 'a', 'run:report', ?)`,
        )
        .run(RUN, at(700));
    });
    try {
      const run = await read("run", RUN);
      const rows = block(run, "waterfall").rows;
      expect(rows.slice(0, 2).map(({ name, sub, label }) => ({ name, sub, label }))).toEqual([
        { name: "排队", sub: "在等“明天适合去镰仓吗？”", label: "700 毫秒" },
        { name: "准备", sub: null, label: "300 毫秒" },
      ]);
      const legend = block(run, "stack").legend;
      expect(legend).toContainEqual({ swatch: "wait", label: "排队 700 毫秒" });
      expect(legend).toContainEqual({ swatch: "prep", label: "准备 300 毫秒" });
      const step = await read("step", `${RUN}|0`);
      expect(step.title).toBe("排队");
      expect(block(step, "pairs").pairs).toContainEqual({
        key: "原因",
        value: "在等“明天适合去镰仓吗？”",
        valueTone: "ink",
      });
    } finally {
      await close();
    }
  });

  it("REVERSE: [ADR-0395] shows no line for waiting when the run started at once", async () => {
    const { read, close } = await developer((database) => {
      database
        .prepare(
          `INSERT INTO run_starts (run_id, owner_id, agent_id, waited_for_run_id, started_at)
           VALUES (?, 'o', 'a', NULL, ?)`,
        )
        .run(RUN, at(20));
    });
    try {
      const run = await read("run", RUN);
      expect(block(run, "waterfall").rows.map((row) => row.name)).not.toContain("排队");
      expect(block(run, "stack").legend.map((entry) => entry.label)).toEqual([
        "模型 5.0 秒",
        "工具 1.5 秒",
        "准备 1.0 秒",
      ]);
    } finally {
      await close();
    }
  });

  it("says the run is gone instead of failing when the run is not recorded", async () => {
    const { read, close } = await developer();
    try {
      const missing = await read("run", "run:missing");
      expect(missing.blocks).toEqual([
        {
          kind: "card",
          rows: [expect.objectContaining({ title: "找不到这一轮的记录", titleTone: "sub" })],
        },
      ]);
    } finally {
      await close();
    }
  });
});
