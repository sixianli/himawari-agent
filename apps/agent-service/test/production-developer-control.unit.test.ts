import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { afterEach, describe, expect, it } from "vitest";
import {
  ProductionDeveloperControl,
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

async function developer(seeder: Seeder | null, main: object | null = null) {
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
  const releases = path.join(stateRoot, "releases");
  await mkdir(releases);
  if (main) await writeFile(path.join(releases, "main.json"), JSON.stringify(main));
  const control = new ProductionDeveloperControl({
    ownerId: "o",
    agentId: "a",
    timeZone: "Asia/Tokyo",
    metrics: repository.developerMetrics(),
    releaseHistory: releaseHistoryReader(releases, "Asia/Tokyo"),
    clock: { now: () => NOW },
  });
  const read = async (
    screen: DeveloperScreenName,
    range: { from?: number; to?: number } = {},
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
        payload: { screen, target: null, from: range.from ?? null, to: range.to ?? null },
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
  swatch: null,
  spark: null,
  open: null,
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
            row("App", "闪退 1 次", { valueTone: "red" }),
            row("服务器", "意外重启 1 次 · 2026.1204.2", { valueTone: "red" }),
            row("模型服务", "出错 25%", { valueTone: "red" }),
          ],
        },
        { kind: "section", title: "要处理 3" },
        {
          kind: "card",
          rows: [
            row("失败", "1 / 4 轮", {
              valueTone: "red",
              spark: { values: [0, 0, 0, 0, 1, 0, 0, 0], ticks: tick },
            }),
            row("对话 10 秒内出字", "50%", {
              valueTone: "red",
              spark: { values: [1, null, 0, null, null, null, null, null], ticks: tick },
            }),
            row("缓存命中率", "48%", {
              valueTone: "red",
              detail: "本该命中没命中 1 次",
              detailTone: "red",
              spark: { values: [1, null, 0.3, null, null, null, null, null], ticks: tick },
            }),
          ],
        },
        { kind: "section", title: "正常" },
        {
          kind: "card",
          rows: [
            row("工具出错", "1 / 2 次"),
            row("你叫停或拒绝", "1 / 2 轮"),
            row("本月花费", "$2.50 / $155", {
              spark: {
                values: [500_000, 0, 2_000_000, 0, 0, 0, 0, 0],
                ticks: tick,
              },
            }),
          ],
        },
        { kind: "section", title: "轮次" },
        { kind: "card", rows: [row("所有轮次", "4", { valueTone: "sub" })] },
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
            row("App", "正常", { valueTone: "sub" }),
            row("服务器", "正常", { valueTone: "sub" }),
            row("模型服务", "正常", { valueTone: "sub" }),
          ],
        },
        { kind: "section", title: "正常" },
        {
          kind: "card",
          rows: [
            row("失败", "0 / 0 轮", { spark: { values: [0, 0, 0, 0, 0, 0, 0, 0], ticks: [] } }),
            row("对话 10 秒内出字", "—", {
              spark: { values: [null, null, null, null, null, null, null, null], ticks: [] },
            }),
            row("缓存命中率", "—", {
              spark: { values: [null, null, null, null, null, null, null, null], ticks: [] },
            }),
            row("工具出错", "0 / 0 次"),
            row("你叫停或拒绝", "0 / 0 轮"),
            row("本月花费", "$0.00 / $155", {
              spark: { values: [0, 0, 0, 0, 0, 0, 0, 0], ticks: [] },
            }),
          ],
        },
        { kind: "section", title: "轮次" },
        { kind: "card", rows: [row("所有轮次", "0", { valueTone: "sub" })] },
      ]);
    } finally {
      await close();
    }
  });

  it("keeps the range inside now and 400 days and refuses screens that are not built", async () => {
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
    } finally {
      await close();
    }
  });
});
