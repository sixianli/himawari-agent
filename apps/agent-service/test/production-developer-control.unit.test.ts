import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone } from "@himawari-agent/application";
import {
  ContractValidationError,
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
import type { FrameResolver } from "../src/developer-screens/call-stack.js";
import {
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  payloadTextReader,
  releaseHistoryReader,
} from "../src/production-developer-control.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const NOW = "2026-12-08T03:00:00.000Z";
const LIVE_SHA = "2222222222220000000000000000000000000000";

type Seeder = (database: ReturnType<typeof openQualifiedDatabase>) => void;

function busyWeek(database: ReturnType<typeof openQualifiedDatabase>): void {
  const run = (id: string, source: string, status: string, createdAt: string) => {
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES (?, 'o', 'a', NULL, ?, ?, 'source', 'p', 'proof', ?)`,
      )
      .run(`t-${id}`, `key-${id}`, source, createdAt);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', NULL, 'session', ?, 0, ?, ?, ?)`,
      )
      .run(id, `t-${id}`, status, createdAt, createdAt);
  };
  run("chat-fast", "user_message", "completed", "2026-12-01T05:00:00.000Z");
  run("chat-slow", "user_message", "completed", "2026-12-03T01:00:00.000Z");
  run("inbox-failed", "schedule", "failed", "2026-12-05T00:00:00.000Z");
  run("chat-stopped", "user_message", "cancelled", "2026-12-06T00:00:00.000Z");
  run("before-range", "user_message", "failed", "2026-11-30T00:00:00.000Z");
  const firstText = (runId: string, at: string) =>
    database
      .prepare(
        `INSERT INTO run_first_text_observations (owner_id, agent_id, run_id, first_text_at)
         VALUES ('o', 'a', ?, ?)`,
      )
      .run(runId, at);
  firstText("chat-fast", "2026-12-01T05:00:03.000Z");
  firstText("chat-slow", "2026-12-03T01:00:15.000Z");
  const toolCall = (id: string, outcome: string) =>
    database
      .prepare(
        `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool,
           outcome, duration_ms, occurred_at)
         VALUES ('o', 'a', 'chat-slow', ?, 'web_search', ?, 10, '2026-12-03T01:00:01.000Z')`,
      )
      .run(id, outcome);
  toolCall("ok", "succeeded");
  toolCall("broken", "failed");
  toolCall("refused", "not_dispatched");
  database
    .prepare(
      `INSERT INTO developer_recording_starts (metric, started_at)
       VALUES ('tool_calls', '2026-12-01T00:00:00.000Z'), ('owner_stops', '2026-12-02T00:00:00.000Z')`,
    )
    .run();
  const call = (runId: string, id: string, at: string, input: number, cacheRead: number) =>
    database
      .prepare(
        `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
           source, provider, model, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, cache_reported, occurred_at)
         VALUES ('o', 'a', ?, ?, 'chat', 'agent-stream', 'opencode', 'deepseek', ?, 10, ?, 0, 1, ?)`,
      )
      .run(runId, id, input, cacheRead, at);
  call("chat-fast", "a1", "2026-12-01T05:00:02.000Z", 1000, 1000);
  call("chat-slow", "b1", "2026-12-03T01:00:05.000Z", 1000, 0);
  call("chat-slow", "b2", "2026-12-03T01:01:00.000Z", 1000, 900);
  call("chat-slow", "b3", "2026-12-03T01:02:00.000Z", 1000, 0);
  const invocation = (id: string, status: "settled" | "unknown") =>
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
         VALUES ('o', 'a', 'chat-slow', 'slot', @sequence, @id, 'm', 'opencode', 'deepseek',
           'private', 'agent-stream', 1, 1, 1, 1, 1, 'f', 10, 'run:chat-slow', @id, 'lease',
           'deployment', 1, 1, 'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', @status,
           @at, @at, @observed, @settled, @cost, @reason)`,
      )
      .run({
        id,
        sequence: id.charCodeAt(1),
        status,
        at: "2026-12-03T01:00:04.000Z",
        observed: status === "unknown" ? "2026-12-03T01:00:04.000Z" : null,
        settled: status === "settled" ? "2026-12-03T01:00:04.000Z" : null,
        cost: status === "settled" ? 10 : null,
        reason: status === "unknown" ? "provider_unresolved" : null,
      });
  invocation("i1", "settled");
  invocation("i2", "settled");
  invocation("i3", "settled");
  invocation("i4", "unknown");
  database
    .prepare(
      `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
         data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
       VALUES ('o', 'a', 'run:chat-slow', 'run', 'chat-slow', 'private', 0, 0, 'active', 0)`,
    )
    .run();
  const spend = (key: string, at: string, micros: number) =>
    database
      .prepare(
        `INSERT INTO model_budget_allocations (owner_id, agent_id, account_id, operation_key,
           model_ref, data_classification, estimated_cost_micros, actual_cost_micros, status,
           reserved_at, settled_at)
         VALUES ('o', 'a', 'run:chat-slow', ?, 'm', 'private', ?, ?, 'settled', ?, ?)`,
      )
      .run(key, micros, micros, at, at);
  spend("last-month", "2026-11-30T10:00:00.000Z", 9_000_000);
  spend("tokyo-first-hour", "2026-11-30T16:00:00.000Z", 500_000);
  spend("week", "2026-12-03T01:00:04.000Z", 2_000_000);
  const release = (name: string, at: string) =>
    database
      .prepare(
        `INSERT INTO service_release_starts (owner_id, agent_id, release, started_at)
         VALUES ('o', 'a', ?, ?)`,
      )
      .run(name, at);
  release("2026-11-28-c111111111111", "2026-11-28T00:00:00.000Z");
  release("2026-12-04-c222222222222", "2026-12-04T00:00:00.000Z");
  database
    .prepare(
      `INSERT INTO app_reports (owner_id, agent_id, entry_id, kind, occurred_at, duration_ms,
         platform, app_version, app_build, os_version, received_at)
       VALUES ('o', 'a', 'crash-1', 'crash', '2026-12-04T05:00:00.000Z', NULL, 'ios', '1.0', '1',
         '26.0', '2026-12-04T05:00:00.000Z')`,
    )
    .run();
  const process = (startedAt: string, last: string) =>
    database
      .prepare(
        `INSERT INTO service_processes (owner_id, agent_id, started_at, release, last_sample_at)
         VALUES ('o', 'a', ?, NULL, ?)`,
      )
      .run(startedAt, last);
  process("2026-12-02T00:00:00.000Z", "2026-12-03T00:00:00.000Z");
  process("2026-12-04T00:00:00.000Z", "2026-12-08T02:59:00.000Z");
}

interface StoredText {
  readonly ref: string;
  readonly text: string;
  readonly classification: "private" | "restricted";
}

async function developer(
  seeder: Seeder | null,
  main: object | null = null,
  texts: readonly StoredText[] = [],
  resolveFrame?: FrameResolver,
) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-screens-"));
  directories.push(stateRoot);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seeder?.(database);
  } finally {
    database.close();
  }
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "developer-kek@v1": new Uint8Array(32).fill(5) }),
    activeKey: { keyRef: "developer-kek", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const payloads = repository.payloadStore("o" as never, "a" as never);
  for (const stored of texts)
    await payloads.put(
      await protector.protect({
        ownerId: "o" as never,
        agentId: "a" as never,
        ref: stored.ref,
        dataClassification: stored.classification,
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(stored.text),
        createdAt: NOW,
      }),
    );
  const releases = path.join(stateRoot, "releases");
  await mkdir(releases);
  if (main) await writeFile(path.join(releases, "main.json"), JSON.stringify(main));
  const control = new ProductionDeveloperControl({
    ownerId: "o",
    agentId: "a",
    timeZone: fixedTimeZone("Asia/Tokyo"),
    metrics: repository.developerMetrics(),
    releaseHistory: releaseHistoryReader(releases, fixedTimeZone("Asia/Tokyo")),
    evalRounds: evalRoundsReader(path.join(stateRoot, "evals", "rounds.jsonl")),
    clock: { now: () => NOW },
    question: payloadTextReader({
      ownerId: "o" as never,
      agentId: "a" as never,
      payloads,
      protector,
    }),
    ...(resolveFrame ? { symbols: async () => resolveFrame } : {}),
    contextLimits: contextLimitsOf([]),
  });
  const read = async (
    screen: DeveloperScreenName,
    range: { from?: number; to?: number } = {},
    target: string | null = null,
  ): Promise<DeveloperScreen> => {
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
        payload: { screen, target, from: range.from ?? null, to: range.to ?? null },
      }) as never,
    );
    expect(gatewayV2MessageSchema.parse(snapshot)).toEqual(snapshot);
    if (snapshot.type !== "developer.screen.snapshot") throw new Error(snapshot.type);
    return snapshot.payload;
  };
  return { read, close: () => repository.close() };
}

const MAIN = {
  schema: "himawari-main-history.v1",
  since: "2026-11-01T00:00:00.000Z",
  head: LIVE_SHA,
  commits: [
    {
      sha: "1111111111110000000000000000000000000000",
      at: "2026-12-03T16:00:00.000Z",
      pr: 1,
      title: "first of the day",
      deployable: true,
    },
    { sha: LIVE_SHA, at: "2026-12-03T17:00:00.000Z", pr: 2, title: "live", deployable: true },
  ],
  releases: {},
};

const row = (title: string, value: string | null, extra: object = {}) => ({
  title,
  titleTone: "ink",
  detail: null,
  detailTone: "sub",
  value,
  valueTone: "ink",
  compare: null,
  swatch: null,
  spark: null,
  open: null,
  reveal: null,
  ...extra,
});

describe("[ADR-0327] developer home screen", () => {
  it("puts every metric past its red line under 要处理 and the rest under 正常", async () => {
    const { read, close } = await developer(busyWeek, MAIN);
    try {
      const home = await read("home");
      expect(home.range).toEqual({
        from: Date.parse("2026-12-01T03:00:00.000Z"),
        to: Date.parse(NOW),
      });
      const tick = [69 / 168];
      expect(home.blocks).toEqual([
        {
          kind: "card",
          rows: [
            row("App", "闪退 1 次", { valueTone: "red", open: { screen: "app", target: null } }),
            row("服务器", "意外重启 1 次 · 2026.1204.2", {
              valueTone: "red",
              open: { screen: "server", target: null },
            }),
            row("模型服务", "出错 25%", {
              valueTone: "red",
              open: { screen: "model", target: null },
            }),
            row("记忆整理", "正常", {
              valueTone: "sub",
              open: { screen: "memory", target: null },
            }),
          ],
        },
        { kind: "section", title: "要处理 3" },
        {
          kind: "card",
          rows: [
            row("失败", "1 / 4 轮", {
              valueTone: "red",
              open: { screen: "failed", target: null },
              spark: { values: [0, 0, 0, 0, 1, 0, 0, 0], ticks: tick },
            }),
            row("对话 10 秒内出字", "50%", {
              valueTone: "red",
              open: { screen: "ttft", target: null },
              spark: { values: [1, null, 0, null, null, null, null, null], ticks: tick },
            }),
            row("缓存命中率", "48%", {
              valueTone: "red",
              detail: "本该命中没命中 1 次",
              detailTone: "red",
              spark: { values: [1, null, 0.3, null, null, null, null, null], ticks: tick },
              open: { screen: "cache", target: null },
            }),
          ],
        },
        { kind: "section", title: "正常" },
        {
          kind: "card",
          rows: [
            row("评测退步", "没有成绩", { open: { screen: "evals", target: null } }),
            row("工具执行出错", "1 / 3 次", {
              detail: "另有 1 次没执行就被拦下",
              open: { screen: "tools", target: null },
            }),
            row("你叫停或拒绝", "1 / 2 轮", { open: { screen: "quality", target: null } }),
            row("本月花费", "$2.50 / $155", {
              open: { screen: "money", target: null },
              spark: {
                values: [500_000, 0, 2_000_000, 0, 0, 0, 0, 0],
                ticks: tick,
              },
            }),
          ],
        },
        { kind: "section", title: "功能" },
        {
          kind: "card",
          rows: [
            row("长期记忆", "没有成绩", {
              detail: "评测漏掉",
              open: { screen: "feature", target: "memory" },
            }),
            row("接应用办事", "33%", {
              detail: "工具执行出错率",
              open: { screen: "feature", target: "apps" },
            }),
            row("主动", "—", {
              detail: "提案被拒或没理",
              open: { screen: "feature", target: "proactive" },
            }),
            row("拆任务", "0 次", {
              detail: "子任务失败",
              open: { screen: "feature", target: "tasks" },
            }),
          ],
        },
        { kind: "section", title: "轮次" },
        {
          kind: "card",
          rows: [
            row("所有轮次", "4", {
              valueTone: "sub",
              open: { screen: "runs", target: "all" },
            }),
          ],
        },
      ]);
    } finally {
      await close();
    }
  });

  it("shows a quiet home with nothing to fix when nothing happened", async () => {
    const { read, close } = await developer(null);
    try {
      const home = await read("home");
      expect(home.blocks).toEqual([
        {
          kind: "card",
          rows: [
            row("App", "正常", { valueTone: "sub", open: { screen: "app", target: null } }),
            row("服务器", "正常", { valueTone: "sub", open: { screen: "server", target: null } }),
            row("模型服务", "正常", { valueTone: "sub", open: { screen: "model", target: null } }),
            row("记忆整理", "正常", {
              valueTone: "sub",
              open: { screen: "memory", target: null },
            }),
          ],
        },
        { kind: "section", title: "正常" },
        {
          kind: "card",
          rows: [
            row("失败", "0 / 0 轮", {
              spark: { values: [0, 0, 0, 0, 0, 0, 0, 0], ticks: [] },
              open: { screen: "failed", target: null },
            }),
            row("对话 10 秒内出字", "—", {
              open: { screen: "ttft", target: null },
              spark: { values: [null, null, null, null, null, null, null, null], ticks: [] },
            }),
            row("评测退步", "没有成绩", { open: { screen: "evals", target: null } }),
            row("缓存命中率", "—", {
              open: { screen: "cache", target: null },
              spark: { values: [null, null, null, null, null, null, null, null], ticks: [] },
            }),
            row("工具执行出错", "0 / 0 次", { open: { screen: "tools", target: null } }),
            row("你叫停或拒绝", "0 / 0 轮", { open: { screen: "quality", target: null } }),
            row("本月花费", "$0.00 / $155", {
              open: { screen: "money", target: null },
              spark: { values: [0, 0, 0, 0, 0, 0, 0, 0], ticks: [] },
            }),
          ],
        },
        { kind: "section", title: "功能" },
        {
          kind: "card",
          rows: [
            row("长期记忆", "没有成绩", {
              detail: "评测漏掉",
              open: { screen: "feature", target: "memory" },
            }),
            row("接应用办事", "—", {
              detail: "工具执行出错率",
              open: { screen: "feature", target: "apps" },
            }),
            row("主动", "—", {
              detail: "提案被拒或没理",
              open: { screen: "feature", target: "proactive" },
            }),
            row("拆任务", "0 次", {
              detail: "子任务失败",
              open: { screen: "feature", target: "tasks" },
            }),
          ],
        },
        { kind: "section", title: "轮次" },
        {
          kind: "card",
          rows: [
            row("所有轮次", "0", {
              valueTone: "sub",
              open: { screen: "runs", target: "all" },
            }),
          ],
        },
      ]);
    } finally {
      await close();
    }
  });

  it("keeps the range inside now and 400 days and refuses a one-item page without its item", async () => {
    const { read, close } = await developer(null);
    try {
      const day = 86_400_000;
      const clipped = await read("home", {
        from: Date.parse(NOW) - day,
        to: Date.parse(NOW) + day,
      });
      expect(clipped.range).toEqual({ from: Date.parse(NOW) - day, to: Date.parse(NOW) });
      await expect(
        read("home", { from: Date.parse(NOW), to: Date.parse(NOW) - 1 }),
      ).rejects.toThrow(ContractValidationError);
      await expect(read("home", { from: Date.parse(NOW) - 401 * day })).rejects.toThrow(
        ContractValidationError,
      );
      await expect(read("step")).rejects.toThrow(ContractValidationError);
      await expect(read("version")).rejects.toThrow(ContractValidationError);
      await expect(read("version", {}, "not-a-release")).rejects.toThrow(ContractValidationError);
    } finally {
      await close();
    }
  });
});

function failures(database: ReturnType<typeof openQualifiedDatabase>): void {
  const run = (
    id: string,
    source: string,
    status: string,
    createdAt: string,
    updatedAt: string,
    message: string | null,
  ) => {
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES (?, 'o', 'a', NULL, ?, ?, ?, 'trigger-payload', 'proof', ?)`,
      )
      .run(`t-${id}`, `key-${id}`, source, message ?? "source", createdAt);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', NULL, 'session', ?, 0, ?, ?, ?)`,
      )
      .run(id, `t-${id}`, status, createdAt, updatedAt);
  };
  const message = (id: string, ref: string) =>
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
           content_ref, classification, committed_at)
         VALUES (?, 'o', 'a', 'thread', 0, ?, 'owner', ?, 'private', '2026-12-01T00:00:00.000Z')`,
      )
      .run(id, Number(id.slice(-1)), ref);
  const failedWith = (runId: string, code: string) =>
    database
      .prepare(
        `INSERT INTO run_coordination_checkpoints (run_id, owner_id, agent_id, revision, phase,
           terminal_status, runtime_event_count, diagnostic_code, updated_at)
         VALUES (?, 'o', 'a', 1, 'failed', 'failed', 0, ?, '2026-12-07T00:00:00.000Z')`,
      )
      .run(runId, code);
  run(
    "asked",
    "user_message",
    "completed",
    "2026-12-02T01:00:00.000Z",
    "2026-12-02T01:00:12.000Z",
    "m-1",
  );
  message("m-1", "ref-asked");
  run(
    "limited-inbox",
    "schedule",
    "failed",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:30.000Z",
    null,
  );
  failedWith("limited-inbox", "PI_MODEL_RATE_LIMITED");
  run(
    "limited-chat",
    "user_message",
    "failed",
    "2026-12-06T02:00:00.000Z",
    "2026-12-06T02:01:30.000Z",
    "m-2",
  );
  message("m-2", "ref-secret");
  failedWith("limited-chat", "PI_MODEL_RATE_LIMITED");
  run(
    "unexplained",
    "user_message",
    "failed",
    "2026-12-07T03:00:00.000Z",
    "2026-12-07T03:00:05.000Z",
    "m-3",
  );
  message("m-3", "ref-unexplained");
  run(
    "older",
    "user_message",
    "failed",
    "2026-11-20T00:00:00.000Z",
    "2026-11-20T00:00:01.000Z",
    null,
  );
  failedWith("older", "PI_MODEL_RATE_LIMITED");
  database
    .prepare(
      `INSERT INTO service_release_starts (owner_id, agent_id, release, started_at)
       VALUES ('o', 'a', '2026-12-04-c333333333333', '2026-12-04T00:00:00.000Z')`,
    )
    .run();
}

const FAILURE_TEXTS: readonly StoredText[] = [
  { ref: "ref-asked", text: "\n  明天东京天气怎么样？\n顺便提醒我带伞", classification: "private" },
  { ref: "ref-secret", text: "我的银行密码是 1234", classification: "restricted" },
  { ref: "ref-unexplained", text: "帮我把周报发给老板", classification: "private" },
];

describe("[ADR-0327] developer failure screens", () => {
  it("counts failed runs per day and groups them by the code the run stopped with", async () => {
    const { read, close } = await developer(failures, null, FAILURE_TEXTS);
    try {
      const failed = await read("failed");
      expect(failed.title).toBe("失败");
      expect(failed.blocks).toEqual([
        {
          kind: "headline",
          items: [
            { value: "3 轮", valueTone: "red", label: "失败 · 共 4 轮", sub: null, subTone: "sub" },
          ],
        },
        {
          kind: "bars",
          bars: [
            { label: "12-01", value: 0 },
            { label: "12-02", value: 0 },
            { label: "12-03", value: 0 },
            { label: "12-04", value: 0 },
            { label: "12-05", value: 1 },
            { label: "12-06", value: 1 },
            { label: "12-07", value: 1 },
            { label: "12-08", value: 0 },
          ],
          maximum: 3,
          redFrom: 1,
          format: "count",
        },
        { kind: "section", title: "按原因" },
        {
          kind: "card",
          rows: [
            row("模型服务限流（429）", "2 轮", {
              detail: "模型调用",
              valueTone: "red",
              open: { screen: "cause", target: "PI_MODEL_RATE_LIMITED" },
            }),
            row("没记下原因", "1 轮", {
              detail: "—",
              valueTone: "red",
              open: { screen: "cause", target: "none" },
            }),
          ],
        },
        { kind: "section", title: "这几轮" },
        {
          kind: "card",
          rows: [
            row("12-07 12:00", "2026-12-04-c333333333333", {
              valueTone: "sub",
              open: { screen: "run", target: "unexplained" },
            }),
            row("12-06 11:00", "2026-12-04-c333333333333", {
              valueTone: "sub",
              open: { screen: "run", target: "limited-chat" },
            }),
            row("12-05 09:00", "2026-12-04-c333333333333", {
              valueTone: "sub",
              open: { screen: "run", target: "limited-inbox" },
            }),
          ],
        },
      ]);
    } finally {
      await close();
    }
  });

  it("shows no red and no cause list when nothing failed", async () => {
    const { read, close } = await developer(null);
    try {
      const failed = await read("failed");
      expect(failed.blocks).toHaveLength(2);
      expect(failed.blocks[0]).toEqual({
        kind: "headline",
        items: [
          { value: "0 轮", valueTone: "ink", label: "失败 · 共 0 轮", sub: null, subTone: "sub" },
        ],
      });
    } finally {
      await close();
    }
  });

  it("lists the runs of one cause with the first line of what was asked, and withholds secret text", async () => {
    const { read, close } = await developer(failures, null, FAILURE_TEXTS);
    try {
      const cause = await read("cause", {}, "PI_MODEL_RATE_LIMITED");
      expect(cause.blocks).toEqual([
        {
          kind: "pairs",
          pairs: [
            { key: "错误", value: "模型服务限流（429）", valueTone: "ink" },
            { key: "出在", value: "模型调用", valueTone: "ink" },
            { key: "次数", value: "2", valueTone: "ink" },
            { key: "涉及版本", value: "2026-12-04-c333333333333", valueTone: "ink" },
          ],
        },
        { kind: "section", title: "这几轮 · 点进去看是哪一步" },
        {
          kind: "card",
          rows: [
            row("对话", "失败", {
              open: { screen: "run", target: "limited-chat" },
              detail: "12-06 11:00 · 1.5 分钟 · 工具 0 次 · 2026-12-04-c333333333333",
              valueTone: "red",
            }),
            row("收件箱", "失败", {
              open: { screen: "run", target: "limited-inbox" },
              detail: "12-05 09:00 · 30.0 秒 · 工具 0 次 · 2026-12-04-c333333333333",
              valueTone: "red",
            }),
          ],
        },
      ]);
      const unexplained = await read("cause", {}, "none");
      expect(unexplained.blocks[2]).toEqual({
        kind: "card",
        rows: [
          row("帮我把周报发给老板", "失败", {
            open: { screen: "run", target: "unexplained" },
            detail: "12-07 12:00 · 5.0 秒 · 工具 0 次 · 2026-12-04-c333333333333",
            valueTone: "red",
          }),
        ],
      });
    } finally {
      await close();
    }
  });

  it("lists every run with filters that count what each one keeps", async () => {
    const { read, close } = await developer(failures, null, FAILURE_TEXTS);
    try {
      const all = await read("runs", {}, "all");
      expect(all.blocks[0]).toEqual({
        kind: "picker",
        options: [
          { label: "全部 4", selected: true, open: { screen: "runs", target: "all" } },
          { label: "失败 3", selected: false, open: { screen: "runs", target: "failed" } },
          { label: "慢 0", selected: false, open: { screen: "runs", target: "slow" } },
          { label: "叫停 0", selected: false, open: { screen: "runs", target: "halted" } },
          { label: "工具执行出错 0", selected: false, open: { screen: "runs", target: "tool" } },
        ],
      });
      expect(all.blocks[1]).toMatchObject({
        kind: "card",
        rows: [
          { title: "帮我把周报发给老板", value: "失败", valueTone: "red" },
          { title: "对话" },
          { title: "收件箱", detail: "12-05 09:00 · 收件箱" },
          {
            title: "明天东京天气怎么样？",
            detail: "12-02 10:00 · 对话",
            value: null,
            valueTone: "sub",
          },
        ],
      });
      const slow = await read("runs", {}, "slow");
      expect(slow.blocks[1]).toEqual({
        kind: "card",
        rows: [row("这段时间没有", null, { titleTone: "sub" })],
      });
    } finally {
      await close();
    }
  });
});

function answeredAfterTools(database: ReturnType<typeof openQualifiedDatabase>): void {
  busyWeek(database);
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
       VALUES ('o', 'a', 'chat-slow', 'slot', 99, 'answer', 'm', 'opencode', 'deepseek',
         'private', 'agent-stream', 1, 1, 1, 1, 1, 'f', 10, 'run:chat-slow', 'answer', 'lease',
         'deployment', 1, 1, 'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', 'settled',
         '2026-12-03T01:00:10.000Z', '2026-12-03T01:00:10.000Z', NULL,
         '2026-12-03T01:00:20.000Z', 10, NULL)`,
    )
    .run();
}

describe("[ADR-0327] developer first-text screen", () => {
  it("plots every chat run and splits its wait into preparing, calling tools and the model", async () => {
    const { read, close } = await developer(answeredAfterTools);
    try {
      const ttft = await read("ttft");
      expect(ttft.title).toBe("首字时间");
      expect(ttft.blocks).toEqual([
        {
          kind: "headline",
          items: [
            {
              value: "50%",
              valueTone: "red",
              label: "对话里 10 秒内出第一个字",
              sub: "目标 ≥ 90% · 2 轮 · P50 3.0 秒 · P90 15.0 秒",
              subTone: "sub",
            },
          ],
        },
        {
          kind: "scatter",
          from: Date.parse("2026-12-01T03:00:00.000Z"),
          to: Date.parse(NOW),
          thresholdMs: 10_000,
          deploys: [Date.parse("2026-12-04T00:00:00.000Z")],
          legend: [
            { swatch: "tool", label: "先调工具" },
            { swatch: "model", label: "模型出第一个字前" },
            { swatch: "prep", label: "准备上下文" },
          ],
          points: [
            {
              t: Date.parse("2026-12-01T05:00:00.000Z"),
              ms: 3000,
              scale: 0.2,
              lead: null,
              parts: [],
              row: row("对话", "3.0 秒", {
                detail: "12-01 14:00 · 对话",
                open: { screen: "run", target: "chat-fast" },
              }),
            },
            {
              t: Date.parse("2026-12-03T01:00:00.000Z"),
              ms: 15_000,
              scale: 1,
              lead: "tool",
              parts: [
                { swatch: "prep", share: 4 / 15 },
                { swatch: "tool", share: 6 / 15 },
                { swatch: "model", share: 5 / 15 },
              ],
              row: row("先调工具 6.0 秒 · web_search ×3", "15.0 秒", {
                open: { screen: "run", target: "chat-slow" },
                detail: "12-03 10:00 · 对话",
                valueTone: "red",
              }),
            },
          ],
        },
        { kind: "section", title: "慢在哪" },
        {
          kind: "stack",
          head: null,
          bars: [
            {
              label: "全部轮次",
              total: "15.0s",
              spoken:
                "全部轮次平均 15.0 秒出第一个字：准备上下文 4.0 秒，先调工具 6.0 秒，模型出第一个字前 5.0 秒",
              scale: 1,
              segments: [
                { swatch: "prep", share: 4 / 15 },
                { swatch: "tool", share: 6 / 15 },
                { swatch: "model", share: 5 / 15 },
              ],
            },
            {
              label: "最慢 10%",
              total: "15.0s",
              spoken:
                "最慢 10% 的轮次平均 15.0 秒出第一个字：准备上下文 4.0 秒，先调工具 6.0 秒，模型出第一个字前 5.0 秒",
              scale: 1,
              segments: [
                { swatch: "prep", share: 4 / 15 },
                { swatch: "tool", share: 6 / 15 },
                { swatch: "model", share: 5 / 15 },
              ],
            },
          ],
          legend: [],
          caption: null,
        },
        {
          kind: "card",
          rows: [
            row("准备上下文", "4.0s", {
              compare: "→ 4.0s",
              detail: "读记忆、拼提示词",
              swatch: "prep",
            }),
            row("先调工具", "6.0s", {
              compare: "→ 6.0s",
              detail: "回答前先查东西，用户在这段只看到“在想”",
              swatch: "tool",
            }),
            row("模型出第一个字前", "5.0s", {
              compare: "→ 5.0s",
              detail: "模型排队和思考",
              swatch: "model",
            }),
          ],
        },
        { kind: "section", title: "最慢的几轮" },
        {
          kind: "card",
          rows: [
            row("对话", "15.0 秒", {
              detail: "12-03 10:00",
              valueTone: "red",
              open: { screen: "run", target: "chat-slow" },
            }),
            row("对话", "3.0 秒", {
              detail: "12-01 14:00",
              open: { screen: "run", target: "chat-fast" },
            }),
          ],
        },
      ]);
    } finally {
      await close();
    }
  });

  it("leaves out inbox runs and shows only the headline when no one waited", async () => {
    const { read, close } = await developer(failures, null, FAILURE_TEXTS);
    try {
      const ttft = await read("ttft");
      expect(ttft.blocks).toEqual([
        {
          kind: "headline",
          items: [
            {
              value: "—",
              valueTone: "ink",
              label: "对话里 10 秒内出第一个字",
              sub: "目标 ≥ 90% · 0 轮 · P50 — · P90 —",
              subTone: "sub",
            },
          ],
        },
        expect.objectContaining({ kind: "scatter", points: [] }),
      ]);
    } finally {
      await close();
    }
  });
});

const HANG_STACK = JSON.stringify({
  callStackTree: {
    callStackPerThread: true,
    callStacks: [
      {
        threadAttributed: false,
        callStackRootFrames: [{ binaryName: "Foundation", binaryUUID: "F", sampleCount: 1 }],
      },
      {
        threadAttributed: true,
        callStackRootFrames: [
          {
            binaryName: "libsystem_kernel.dylib",
            binaryUUID: "K",
            offsetIntoBinaryTextSegment: 10,
            sampleCount: 1,
            subFrames: [
              {
                binaryName: "Himawari",
                binaryUUID: "APP",
                offsetIntoBinaryTextSegment: 4096,
                sampleCount: 1,
                subFrames: [
                  { binaryName: "UIKitCore", binaryUUID: "U", offsetIntoBinaryTextSegment: 7 },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
});

function appWeek(database: ReturnType<typeof openQualifiedDatabase>): void {
  const scroll = (
    id: string,
    source: "app" | "metrickit",
    screen: string | null,
    build: string,
    version: string,
    end: string,
    scrollMs: number | null,
    hitchMs: number | null,
    ratio: number,
  ) =>
    database
      .prepare(
        `INSERT INTO app_scroll_hitches (owner_id, agent_id, entry_id, source, screen, period_start,
           period_end, scroll_ms, hitch_ms, hitch_ratio_ms_per_s, platform, app_version, app_build,
           os_version, received_at)
         VALUES ('o', 'a', ?, ?, ?, ?, ?, ?, ?, ?, 'ios', ?, ?, '26.1', ?)`,
      )
      .run(
        id,
        source,
        screen,
        end.replace("T12", "T00"),
        end,
        scrollMs,
        hitchMs,
        ratio,
        version,
        build,
        end,
      );
  scroll(
    "s471",
    "app",
    "chat",
    "471",
    "2026.1207.1",
    "2026-12-02T12:00:00.000Z",
    600000,
    12900,
    21.5,
  );
  scroll(
    "s482c",
    "app",
    "chat",
    "482",
    "2026.1208.2",
    "2026-12-04T12:00:00.000Z",
    930000,
    4000,
    4.3,
  );
  scroll(
    "s482m",
    "app",
    "memory",
    "482",
    "2026.1208.2",
    "2026-12-05T12:00:00.000Z",
    150000,
    465,
    3.1,
  );
  scroll(
    "s490c",
    "app",
    "chat",
    "490",
    "2026.1209.1",
    "2026-12-07T12:00:00.000Z",
    512000,
    4045,
    7.9,
  );
  scroll(
    "s490m",
    "app",
    "memory",
    "490",
    "2026.1209.1",
    "2026-12-07T12:30:00.000Z",
    98000,
    549,
    5.6,
  );
  scroll(
    "k482",
    "metrickit",
    null,
    "482",
    "2026.1208.2",
    "2026-12-06T12:00:00.000Z",
    null,
    null,
    4.6,
  );
  scroll(
    "k490",
    "metrickit",
    null,
    "490",
    "2026.1209.1",
    "2026-12-07T12:00:00.000Z",
    null,
    null,
    7.4,
  );
  scroll(
    "old",
    "metrickit",
    null,
    "460",
    "2026.1129.1",
    "2026-11-29T12:00:00.000Z",
    null,
    null,
    30,
  );
  const report = (
    id: string,
    kind: string,
    at: string,
    ms: number | null,
    build: string,
    version: string,
    stack: string | null,
  ) =>
    database
      .prepare(
        `INSERT INTO app_reports (owner_id, agent_id, entry_id, kind, occurred_at, duration_ms,
           platform, app_version, app_build, os_version, received_at, call_stack)
         VALUES ('o', 'a', ?, ?, ?, ?, 'ios', ?, ?, '26.1', ?, ?)`,
      )
      .run(id, kind, at, ms, version, build, at, stack);
  report("h1", "hang", "2026-12-07T10:00:00.000Z", 1800, "490", "2026.1209.1", HANG_STACK);
  report("h2", "hang", "2026-12-06T10:00:00.000Z", 1200, "482", "2026.1208.2", null);
  report("off-1", "server_unreachable", "2026-12-05T01:00:00.000Z", 0, "482", "2026.1208.2", null);
  report("off-2", "server_unreachable", "2026-12-06T01:00:00.000Z", 0, "482", "2026.1208.2", null);
  report(
    "open-1",
    "launch_to_usable",
    "2026-12-06T02:00:00.000Z",
    1000,
    "482",
    "2026.1208.2",
    null,
  );
  report(
    "open-2",
    "launch_to_usable",
    "2026-12-07T02:00:00.000Z",
    1400,
    "490",
    "2026.1209.1",
    null,
  );
}

const APP_SYMBOLS: FrameResolver = (frame) =>
  frame.uuid === "APP" && frame.offset === 4096
    ? { name: "BubbleLayout.place(_:)", location: "BubbleLayout.swift:88" }
    : null;

describe("[ADR-0327] developer app screens", () => {
  it("shows the newest build's scroll hitches, every build against the one before, and the other app reports", async () => {
    const { read, close } = await developer(appWeek);
    try {
      const app = await read("app");
      expect(app.title).toBe("App");
      expect(app.blocks[0]).toEqual({
        kind: "headline",
        items: [
          {
            value: "7.5 ms/s",
            valueTone: "red",
            label: "滚动掉帧 · 2026.1209.1",
            sub: "目标 < 5 ms/s",
            subTone: "sub",
          },
        ],
      });
      expect(app.blocks[1]).toMatchObject({
        kind: "timeline",
        points: [
          { t: Date.parse("2026-12-06T06:00:00.000Z"), v: 4.6 },
          { t: Date.parse("2026-12-07T06:00:00.000Z"), v: 7.4 },
        ],
        dots: true,
        minimum: 0,
        maximum: 10,
        target: 5,
        redAbove: 5,
      });
      expect(app.blocks[2]).toEqual({ kind: "section", title: "按版本" });
      expect(app.blocks[3]).toEqual({
        kind: "card",
        rows: [
          row("2026.1209.1 (490)", "7.5 ms/s", {
            detail: "比上一版多 3.4 · 滚动 10 分钟 · 卡死 1 次",
            detailTone: "red",
            valueTone: "red",
            open: { screen: "appbuild", target: "490" },
          }),
          row("2026.1208.2 (482)", "4.1 ms/s", {
            detail: "滚动 18 分钟 · 卡死 1 次",
            open: { screen: "appbuild", target: "482" },
          }),
          row("2026.1207.1 (471)", "21.5 ms/s", {
            detail: "滚动 10 分钟 · 卡死 0 次",
            valueTone: "red",
            open: { screen: "appbuild", target: "471" },
          }),
        ],
      });
      expect(app.blocks.slice(4)).toEqual([
        { kind: "section", title: "其他" },
        {
          kind: "card",
          rows: [
            row("闪退", "0 次"),
            row("卡死", "2 次", { valueTone: "red", open: { screen: "hangs", target: null } }),
            row("连不上服务器", "2 次"),
            row("打开到能用", "1.2 秒"),
          ],
        },
      ]);
      const home = await read("home");
      expect(home.blocks[0]).toMatchObject({ kind: "card" });
      expect(home.blocks[0]?.kind === "card" && home.blocks[0].rows[0]).toEqual(
        row("App", "滚动掉帧 7.5 ms/s · 卡死 2 次", {
          valueTone: "red",
          open: { screen: "app", target: null },
        }),
      );
    } finally {
      await close();
    }
  });

  it("splits one build by page, newest hang first, and names the frame where the main thread stuck", async () => {
    const { read, close } = await developer(appWeek, null, [], APP_SYMBOLS);
    try {
      const build = await read("appbuild", {}, "490");
      expect(build.title).toBe("这一版 App");
      expect(build.blocks).toEqual([
        {
          kind: "pairs",
          pairs: [
            { key: "版本", value: "2026.1209.1 (490)", valueTone: "ink" },
            { key: "滚动", value: "10 分钟", valueTone: "ink" },
            { key: "掉帧（App 量）", value: "7.5 ms/s", valueTone: "red" },
            { key: "掉帧（苹果统计）", value: "7.4 ms/s", valueTone: "red" },
          ],
        },
        { kind: "section", title: "按页面" },
        {
          kind: "card",
          rows: [
            row("聊天", "7.9 ms/s", { detail: "滚动 9 分钟", valueTone: "red" }),
            row("记忆", "5.6 ms/s", { detail: "滚动 2 分钟", valueTone: "red" }),
          ],
        },
        { kind: "section", title: "卡死" },
        {
          kind: "card",
          rows: [
            row("BubbleLayout.place(_:)", "1.8 秒", {
              detail: "12-07 19:00 · BubbleLayout.swift:88",
              valueTone: "red",
              open: { screen: "hang", target: "h1" },
            }),
          ],
        },
      ]);
      const hangs = await read("hangs");
      expect(hangs.blocks).toEqual([
        { kind: "section", title: "2 次" },
        {
          kind: "card",
          rows: [
            row("BubbleLayout.place(_:)", "1.8 秒", {
              detail: "12-07 19:00 · BubbleLayout.swift:88",
              valueTone: "red",
              open: { screen: "hang", target: "h1" },
            }),
            row("没带调用栈", "1.2 秒", {
              titleTone: "sub",
              detail: "12-06 19:00",
              valueTone: "red",
              open: { screen: "hang", target: "h2" },
            }),
          ],
        },
      ]);
      const hang = await read("hang", {}, "h1");
      expect(hang.title).toBe("这一次卡死");
      expect(hang.blocks).toEqual([
        {
          kind: "pairs",
          pairs: [
            { key: "时间", value: "12-07 19:00:00", valueTone: "ink" },
            { key: "版本", value: "2026.1209.1 (490)", valueTone: "ink" },
            { key: "卡了", value: "1.8 秒", valueTone: "red" },
          ],
        },
        { kind: "section", title: "卡住时主线程在做什么" },
        {
          kind: "frames",
          frames: [
            { name: "libsystem_kernel.dylib", location: null, own: false },
            { name: "BubbleLayout.place(_:)", location: "BubbleLayout.swift:88", own: true },
            { name: "UIKitCore", location: null, own: false },
          ],
        },
      ]);
    } finally {
      await close();
    }
  });

  it("shows only library names before a build's symbols are on the server", async () => {
    const withData = await developer(appWeek);
    try {
      const hang = await withData.read("hang", {}, "h1");
      expect(hang.blocks[2]).toEqual({
        kind: "frames",
        frames: [
          { name: "libsystem_kernel.dylib", location: null, own: false },
          { name: "Himawari", location: null, own: false },
          { name: "UIKitCore", location: null, own: false },
        ],
      });
      expect((await withData.read("hang", {}, "h2")).blocks[2]).toEqual({
        kind: "card",
        rows: [row("这次没带调用栈", null, { titleTone: "sub" })],
      });
      expect((await withData.read("hang", {}, "missing")).blocks).toEqual([
        { kind: "card", rows: [row("这段时间没有这一次卡死", null, { titleTone: "sub" })] },
      ]);
    } finally {
      await withData.close();
    }
  });

  it("shows nothing red when nothing was measured", async () => {
    const { read, close } = await developer(null);
    try {
      const app = await read("app");
      expect(app.blocks).toEqual([
        {
          kind: "headline",
          items: [
            {
              value: "—",
              valueTone: "ink",
              label: "滚动掉帧",
              sub: "目标 < 5 ms/s",
              subTone: "sub",
            },
          ],
        },
        { kind: "section", title: "按版本" },
        { kind: "card", rows: [row("这段时间没有", null, { titleTone: "sub" })] },
        { kind: "section", title: "其他" },
        {
          kind: "card",
          rows: [
            row("闪退", "0 次"),
            row("卡死", "0 次", { open: { screen: "hangs", target: null } }),
            row("连不上服务器", "0 次"),
            row("打开到能用", "—"),
          ],
        },
      ]);
      const quiet = (await read("home")).blocks[0];
      expect(quiet?.kind === "card" && quiet.rows[0]).toEqual(
        row("App", "正常", { valueTone: "sub", open: { screen: "app", target: null } }),
      );
      expect((await read("appbuild", {}, "490")).blocks).toEqual([
        { kind: "card", rows: [row("这段时间没有这一版的数据", null, { titleTone: "sub" })] },
      ]);
      expect((await read("hangs")).blocks).toEqual([
        { kind: "section", title: "0 次" },
        { kind: "card", rows: [row("这段时间没有", null, { titleTone: "sub" })] },
      ]);
    } finally {
      await close();
    }
  });
});

function memoryWeek(database: ReturnType<typeof openQualifiedDatabase>): void {
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
       VALUES ('main', 'o', 'a', 0, 'open', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    )
    .run();
  const message = (id: string, sequence: number, role: string, at: string) =>
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
           content_ref, classification, committed_at)
         VALUES (?, 'o', 'a', 'main', 0, ?, ?, ?, 'private', ?)`,
      )
      .run(id, sequence, role, `ref-${id}`, at);
  message("msg-1", 1, "owner", "2026-12-05T00:00:00.000Z");
  message("msg-2", 2, "agent", "2026-12-05T00:01:00.000Z");
  message("msg-3", 3, "owner", "2026-12-06T10:00:00.000Z");
  message("msg-4", 4, "agent", "2026-12-06T10:01:00.000Z");
  message("msg-5", 5, "owner", "2026-12-07T01:00:00.000Z");
  message("msg-6", 6, "agent", "2026-12-07T01:01:00.000Z");
  const batch = (
    id: string,
    status: string,
    attempts: number,
    charged: number,
    through: readonly [string, string] | null,
    startedAt: string,
    finishedAt: string | null,
    errorCode: string | null = null,
  ) =>
    database
      .prepare(
        `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts,
           charged_attempts, source_through_at, source_through_message_id, error_code,
           started_at, finished_at)
         VALUES (?, 'o', 'a', 'dream', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        status,
        attempts,
        charged,
        through?.[0] ?? null,
        through?.[1] ?? null,
        errorCode,
        startedAt,
        finishedAt,
      );
  batch(
    "dream:old-give-up",
    "gave_up",
    3,
    0,
    ["2026-12-04T00:00:00.000Z", "msg-0"],
    "2026-12-05T08:00:00.000Z",
    "2026-12-05T08:30:00.000Z",
    "PI_MODEL_AUTH_FAILED",
  );
  batch(
    "dream:first",
    "completed",
    1,
    1,
    ["2026-12-05T00:01:00.000Z", "msg-2"],
    "2026-12-05T18:00:00.000Z",
    "2026-12-05T18:01:00.000Z",
  );
  batch(
    "dream:skipped",
    "gave_up",
    4,
    4,
    ["2026-12-06T10:01:00.000Z", "msg-4"],
    "2026-12-06T18:00:00.000Z",
    "2026-12-06T18:02:00.000Z",
    "PI_MODEL_ERROR",
  );
  batch(
    "dream:caught-up",
    "completed",
    2,
    0,
    ["2026-12-07T01:01:00.000Z", "msg-6"],
    "2026-12-07T18:00:00.000Z",
    "2026-12-07T18:03:00.000Z",
  );
  batch(
    "dream:refused",
    "failed",
    1,
    0,
    null,
    "2026-12-07T20:00:00.000Z",
    "2026-12-07T20:00:01.000Z",
    "PI_MODEL_AUTH_FAILED",
  );
  batch(
    "dream:gone",
    "gave_up",
    1,
    0,
    ["2026-12-03T00:00:00.000Z", "msg-gone"],
    "2026-11-20T00:00:00.000Z",
    "2026-11-20T00:00:01.000Z",
    "MEMORY_DREAM_SOURCE_GONE",
  );
}

describe("model outage plan v2: developer memory consolidation screen", () => {
  it("lists recent consolidations in plain words and each skipped message with a way back to it", async () => {
    const { read, close } = await developer(memoryWeek);
    try {
      const memory = await read("memory");
      expect(memory.title).toBe("记忆整理");
      expect(memory.blocks).toEqual([
        { kind: "section", title: "最近几次" },
        {
          kind: "card",
          rows: [
            row("12-08 05:00", "被拒，没花钱，稍后再试", { valueTone: "sub" }),
            row("12-08 03:03", "补整理 12-06 至 12-07", { valueTone: "sub" }),
            row("12-07 03:02", "跳过 1 条消息", { valueTone: "red" }),
            row("12-06 03:01", "整理完成 · 2 条", { valueTone: "sub" }),
            row("12-05 17:30", "放弃 0 条，没进长期记忆", { valueTone: "red" }),
          ],
        },
        { kind: "section", title: "跳过的消息" },
        {
          kind: "card",
          rows: [
            row("12-06 19:00 你发的一条消息", null, {
              detail: "拆到只剩这一条，花钱试了 3 次都没整理出来，所以没进长期记忆 · msg-3",
              reveal: { threadId: "main", messageId: "msg-3" },
            }),
          ],
        },
        {
          kind: "text",
          label: null,
          body: "点一条回到对话里的那句话。模型断线时整理会等着，不会跳过；只有同一条消息花钱试满 3 次还失败才会出现在这里。",
          style: "body",
          mark: null,
        },
      ]);
      const home = await read("home");
      const status = home.blocks[0];
      expect(status?.kind === "card" && status.rows.at(-1)).toEqual(
        row("记忆整理", "跳过 1 条消息", {
          valueTone: "red",
          open: { screen: "memory", target: null },
        }),
      );
    } finally {
      await close();
    }
  });

  it("says nothing ran and nothing was skipped when the week had no consolidation", async () => {
    const { read, close } = await developer(null);
    try {
      const memory = await read("memory");
      expect(memory.blocks.slice(0, 4)).toEqual([
        { kind: "section", title: "最近几次" },
        { kind: "card", rows: [row("这段时间没有整理", null, { titleTone: "sub" })] },
        { kind: "section", title: "跳过的消息" },
        { kind: "card", rows: [row("没有跳过的消息", null, { titleTone: "sub" })] },
      ]);
    } finally {
      await close();
    }
  });
});
