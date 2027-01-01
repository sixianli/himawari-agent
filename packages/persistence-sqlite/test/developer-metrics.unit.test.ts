import { describe, expect, it } from "vitest";
import {
  openQualifiedDatabase,
  type SqliteDatabase,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { migratedDatabaseBuiltOnce } from "./support/database-built-once.ts";

const SINCE = "2026-12-01T00:00:00.000Z";
const UNTIL = "2026-12-08T00:00:00.000Z";
const MONTH = "2026-11-30T15:00:00.000Z";

const openMigrated = migratedDatabaseBuiltOnce("developer-metrics", async () => undefined);

function seed(database: SqliteDatabase): void {
  database.pragma("foreign_keys = OFF");
  try {
    for (const [owner, agent] of [
      ["o", "a"],
      ["o2", "a2"],
    ]) {
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(agent, owner);
    }
    const agentOf = (owner: string) => (owner === "o" ? "a" : "a2");
    const run = (id: string, owner: string, source: string, status: string, createdAt: string) => {
      database
        .prepare(
          `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
             source_id, payload_ref, source_proof_ref, occurred_at)
           VALUES (?, ?, ?, NULL, ?, ?, 'source', 'p', 'proof', ?)`,
        )
        .run(`t-${id}`, owner, agentOf(owner), `key-${id}`, source, createdAt);
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 'session', ?, 0, ?, ?, ?)`,
        )
        .run(id, owner, agentOf(owner), `t-${id}`, status, createdAt, createdAt);
    };
    run("r-first", "o", "user_message", "completed", SINCE);
    run("r-inbox", "o", "schedule", "failed", "2026-12-03T10:00:00.000Z");
    run("r-before", "o", "user_message", "completed", "2026-11-30T23:59:59.999Z");
    run("r-at-until", "o", "user_message", "completed", UNTIL);
    run("r-other", "o2", "user_message", "completed", "2026-12-02T00:00:00.000Z");
    const approval = (id: string, owner: string, runId: string, status: string) =>
      database
        .prepare(
          `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
             intent_ref, semantic_snapshot_hash, requested_at, decided_at)
           VALUES (?, ?, ?, ?, 0, ?, 'medium', 'p', 'hash', ?, ?)`,
        )
        .run(id, owner, agentOf(owner), runId, status, SINCE, SINCE);
    approval("ap-denied", "o", "r-first", "denied");
    approval("ap-approved", "o", "r-first", "approved");
    approval("ap-other", "o2", "r-other", "denied");
    const ending = (owner: string, runId: string, kind: string) =>
      database
        .prepare(
          `INSERT INTO run_ending_observations (owner_id, agent_id, run_id, ending, confidence,
             steps_succeeded, steps_failed, waiting, went_on, would_go_on, first_gap, recorded_at)
           VALUES (?, ?, ?, ?, 900, 3, 1, 0, 1, 0, 'unproven', ?)`,
        )
        .run(owner, agentOf(owner), runId, kind, SINCE);
    ending("o", "r-first", "done");
    ending("o2", "r-other", "untried");
    const usage = (owner: string, runId: string, invocation: string, at: string) =>
      database
        .prepare(
          `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
             source, provider, model, input_tokens, output_tokens, cache_read_tokens,
             cache_write_tokens, cache_reported, occurred_at)
           VALUES (?, ?, ?, ?, 'chat', 'agent-stream', 'opencode', 'deepseek', 2000, 50, 1500, 0,
             1, ?)`,
        )
        .run(owner, agentOf(owner), runId, invocation, at);
    database
      .prepare(
        `INSERT INTO picture_drawings (id, owner_id, agent_id, drawn_at, model, cost_micros, confirmed)
         VALUES ('drawn-in', 'o', ?, '2026-12-04T10:00:00.000Z', 'muse-image-2.0', 10000, 1),
                ('drawn-early', 'o', ?, '2026-07-01T10:00:00.000Z', 'muse-image-2.0', 10000, 1)`,
      )
      .run(agentOf("o"), agentOf("o"));
    usage("o", "r-before", "call-two-hours-early", "2026-11-30T22:00:00.000Z");
    usage("o", "r-before", "call-half-hour-early", "2026-11-30T23:30:00.000Z");
    usage("o", "r-first", "call-in", "2026-12-01T00:00:02.000Z");
    usage("o2", "r-other", "call-other", "2026-12-02T00:00:02.000Z");
    database
      .prepare(
        `INSERT INTO model_request_parts (owner_id, agent_id, run_id, invocation_id, first_chunk_at)
         VALUES ('o', 'a', 'r-first', 'call-in', '2026-12-01T00:00:03.500Z')`,
      )
      .run();
    const invocation = (
      owner: string,
      runId: string,
      id: string,
      status: string,
      startedAt: string | null,
      reason: string | null,
    ) =>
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
             observed_at, settled_at, released_at, actual_cost_micros, reason_code)
           VALUES (@owner, @agent, @runId, 'slot', @sequence, @id, 'm', 'opencode', 'deepseek',
             'private', 'agent-stream', 1, 0.45, 1.8, 0.055, 0.45, 'f', 10, 'run:' || @runId,
             'model-invocation:' || @id, 'lease',
             'deployment', 1, 1, 'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', @status,
             @reservedAt, @startedAt, @observedAt, @settledAt, @releasedAt, @cost, @reason)`,
        )
        .run({
          owner,
          agent: agentOf(owner),
          runId,
          id,
          sequence: id.length,
          status,
          reservedAt: startedAt ?? SINCE,
          startedAt,
          observedAt: status === "unknown" ? startedAt : null,
          settledAt: status === "settled" ? startedAt : null,
          releasedAt: status === "released" ? SINCE : null,
          cost: status === "settled" ? 10 : null,
          reason,
        });
    invocation("o", "r-first", "call-in", "settled", "2026-12-01T00:00:01.000Z", null);
    invocation(
      "o",
      "r-first",
      "call-lost",
      "unknown",
      "2026-12-01T00:00:05.000Z",
      "provider_unresolved",
    );
    invocation("o", "r-first", "call-released", "released", null, null);
    invocation("o2", "r-other", "call-other", "settled", "2026-12-02T00:00:01.000Z", null);
    const account = (owner: string, runId: string) =>
      database
        .prepare(
          `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
             data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
           VALUES (?, ?, ?, 'run', ?, 'private', 0, 0, 'active', 0)`,
        )
        .run(owner, agentOf(owner), `run:${runId}`, runId);
    account("o", "r-first");
    account("o", "r-inbox");
    account("o2", "r-other");
    const allocation = (
      owner: string,
      runId: string,
      key: string,
      status: string,
      reservedAt: string,
      estimated: number,
      actual: number | null,
    ) =>
      database
        .prepare(
          `INSERT INTO model_budget_allocations (owner_id, agent_id, account_id, operation_key,
             model_ref, data_classification, estimated_cost_micros, actual_cost_micros, status,
             reserved_at, settled_at, observed_at, reason_code)
           VALUES (?, ?, ?, ?, 'm', 'private', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          owner,
          agentOf(owner),
          `run:${runId}`,
          key,
          estimated,
          actual,
          status,
          reservedAt,
          status === "settled" ? reservedAt : null,
          status === "unknown" ? reservedAt : null,
          status === "unknown" ? "provider_unresolved" : null,
        );
    allocation(
      "o",
      "r-first",
      "model-invocation:call-in",
      "settled",
      "2026-12-01T00:00:02.000Z",
      900,
      1200,
    );
    allocation("o", "r-inbox", "unknown", "unknown", "2026-12-03T10:00:01.000Z", 700, null);
    allocation("o", "r-first", "released", "released", "2026-12-01T00:00:03.000Z", 500, null);
    allocation("o", "r-first", "last-month", "settled", "2026-11-30T14:00:00.000Z", 1, 1);
    allocation("o2", "r-other", "other", "settled", "2026-12-02T00:00:02.000Z", 1, 1);
    const release = (owner: string, name: string, at: string) =>
      database
        .prepare(
          `INSERT INTO service_release_starts (owner_id, agent_id, release, started_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(owner, agentOf(owner), name, at);
    release("o", "2026-11-20-c000000000000", "2026-11-20T00:00:00.000Z");
    release("o", "2026-11-28-c111111111111", "2026-11-28T00:00:00.000Z");
    release("o", "2026-12-04-c222222222222", "2026-12-04T00:00:00.000Z");
    release("o2", "2026-12-05-c333333333333", "2026-12-05T00:00:00.000Z");
    const report = (owner: string, entry: string, kind: string, at: string) =>
      database
        .prepare(
          `INSERT INTO app_reports (owner_id, agent_id, entry_id, kind, occurred_at, duration_ms,
             platform, app_version, app_build, os_version, received_at)
           VALUES (?, ?, ?, ?, ?, NULL, 'ios', '1.0', '1', '26.0', ?)`,
        )
        .run(owner, agentOf(owner), entry, kind, at, at);
    report("o", "crash-in", "crash", "2026-12-02T00:00:00.000Z");
    report("o", "crash-before", "crash", "2026-11-29T00:00:00.000Z");
    report("o2", "crash-other", "crash", "2026-12-02T00:00:00.000Z");
    const process = (owner: string, startedAt: string, last: string, stopped: string | null) =>
      database
        .prepare(
          `INSERT INTO service_processes (owner_id, agent_id, started_at, release, last_sample_at,
             stopped_at)
           VALUES (?, ?, ?, NULL, ?, ?)`,
        )
        .run(owner, agentOf(owner), startedAt, last, stopped);
    process(
      "o",
      "2026-11-25T00:00:00.000Z",
      "2026-11-26T00:00:00.000Z",
      "2026-11-26T00:00:00.000Z",
    );
    process("o", "2026-11-29T00:00:00.000Z", "2026-12-02T00:00:00.000Z", null);
    process("o", "2026-12-02T00:01:00.000Z", "2026-12-07T00:00:00.000Z", null);
    process("o2", "2026-12-03T00:00:00.000Z", "2026-12-04T00:00:00.000Z", null);
  } finally {
    database.close();
  }
}

async function openSeeded() {
  const { database, directory: stateRoot } = await openMigrated();
  seed(database);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  return { repository, databasePath: database.name };
}

describe("[ADR-0327] developer facts read from the product database", () => {
  it("reads this owner's runs, calls, spend, releases, reports and processes for the window", async () => {
    const { repository } = await openSeeded();
    try {
      const facts = await repository.developerMetrics().readFacts({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      expect(facts.runs).toEqual([
        {
          id: "r-first",
          createdAt: SINCE,
          updatedAt: SINCE,
          status: "completed",
          source: "user_message",
          firstTextAt: null,
          startedAt: null,
          waitedForOthers: false,
          toolCalls: 0,
          toolFailures: 0,
          stopped: false,
          denied: 1,
          failureCode: null,
          questionRef: "p",
          subthreadTitle: null,
          ending: {
            kind: "done",
            stepsSucceeded: 3,
            stepsFailed: 1,
            waiting: 0,
            wentOn: 1,
            wouldGoOn: false,
            firstGap: "unproven",
          },
        },
        {
          id: "r-inbox",
          createdAt: "2026-12-03T10:00:00.000Z",
          updatedAt: "2026-12-03T10:00:00.000Z",
          status: "failed",
          source: "schedule",
          firstTextAt: null,
          startedAt: null,
          waitedForOthers: false,
          toolCalls: 0,
          toolFailures: 0,
          stopped: false,
          denied: 0,
          failureCode: null,
          questionRef: "p",
          subthreadTitle: null,
          ending: null,
        },
      ]);
      expect(facts.calls.map((call) => call.invocationId)).toEqual([
        "call-half-hour-early",
        "call-in",
      ]);
      expect(facts.calls[1]).toEqual({
        runId: "r-first",
        invocationId: "call-in",
        occurredAt: "2026-12-01T00:00:02.000Z",
        purpose: "chat",
        provider: "opencode",
        model: "deepseek",
        inputTokens: 2000,
        outputTokens: 50,
        cacheReadTokens: 1500,
        cacheWriteTokens: 0,
        cacheWrite5mTokens: null,
        cacheWrite1hTokens: null,
        cacheReported: true,
        shapeRecorded: false,
        comparedInvocationId: null,
        missCause: null,
        missedTokens: null,
        inputPrice: 0.45,
        cacheReadPrice: 0.055,
        cacheWritePrice: 0.45,
      });
      expect(facts.invocations).toEqual([
        {
          runId: "r-first",
          invocationId: "call-in",
          startedAt: "2026-12-01T00:00:01.000Z",
          endedAt: "2026-12-01T00:00:01.000Z",
          status: "settled",
          reasonCode: null,
          firstChunkAt: "2026-12-01T00:00:03.500Z",
        },
        {
          runId: "r-first",
          invocationId: "call-lost",
          startedAt: "2026-12-01T00:00:05.000Z",
          endedAt: "2026-12-01T00:00:05.000Z",
          status: "unknown",
          reasonCode: "provider_unresolved",
          firstChunkAt: null,
        },
      ]);
      expect(facts.spend).toEqual([
        {
          at: "2026-12-01T00:00:02.000Z",
          costMicros: 1200,
          confirmed: true,
          source: "user_message",
          runId: "r-first",
          model: "m",
          pricedAs: {
            model: "deepseek",
            input: 0.45,
            output: 1.8,
            cacheRead: 0.055,
            cacheWrite: 0.45,
          },
        },
        {
          at: "2026-12-03T10:00:01.000Z",
          costMicros: 700,
          confirmed: false,
          source: "schedule",
          runId: "r-inbox",
          model: "m",
          pricedAs: null,
        },
        {
          at: "2026-12-04T10:00:00.000Z",
          costMicros: 10_000,
          confirmed: true,
          source: "look-drawing",
          runId: null,
          model: "muse-image-2.0",
          pricedAs: null,
        },
      ]);
      expect(facts.releases).toEqual([
        { release: "2026-11-28-c111111111111", startedAt: "2026-11-28T00:00:00.000Z" },
        { release: "2026-12-04-c222222222222", startedAt: "2026-12-04T00:00:00.000Z" },
      ]);
      expect(facts.appReports).toEqual([
        {
          entryId: "crash-in",
          kind: "crash",
          occurredAt: "2026-12-02T00:00:00.000Z",
          durationMs: null,
          platform: "ios",
          appVersion: "1.0",
          appBuild: "1",
          callStack: null,
        },
      ]);
      expect(facts.processes.map((process) => process.startedAt)).toEqual([
        "2026-11-29T00:00:00.000Z",
        "2026-12-02T00:01:00.000Z",
      ]);
      expect(facts.recordingStarts).toEqual({ ownerStops: null, toolCalls: null });
    } finally {
      await repository.close();
    }
  });

  it("returns nothing for an empty window and refuses a reversed window or a missing scope", async () => {
    const { repository } = await openSeeded();
    try {
      const metrics = repository.developerMetrics();
      const empty = await metrics.readFacts({
        ownerId: "o",
        agentId: "a",
        since: "2026-10-01T00:00:00.000Z",
        until: "2026-10-08T00:00:00.000Z",
        spendSince: "2026-10-01T00:00:00.000Z",
        actionsSince: "2026-10-01T00:00:00.000Z",
      });
      expect(empty.runs).toEqual([]);
      expect(empty.calls).toEqual([]);
      expect(empty.spend).toEqual([]);
      expect(empty.appReports).toEqual([]);
      await expect(
        metrics.readFacts({
          ownerId: "o",
          agentId: "a",
          since: UNTIL,
          until: SINCE,
          spendSince: MONTH,
          actionsSince: SINCE,
        }),
      ).rejects.toThrow();
      await expect(
        metrics.readFacts({
          ownerId: "",
          agentId: "a",
          since: SINCE,
          until: UNTIL,
          spendSince: MONTH,
          actionsSince: SINCE,
        }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("joins recorded tool calls, first text and owner stops onto each run", async () => {
    const { repository } = await openSeeded();
    try {
      const observations = repository.runObservations();
      const metrics = repository.developerMetrics();
      const ERROR_CODES = {
        succeeded: null,
        failed: "BROWSER_NAVIGATION_FAILED",
        not_dispatched: "TOOL_REJECTED_BEFORE_RUN",
      } as const;
      const toolCall = (
        toolCallId: string,
        outcome: "succeeded" | "failed" | "not_dispatched",
        runId = "r-first",
      ) =>
        observations.recordToolCall({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: runId as never,
          toolCallId,
          tool: "web_search",
          outcome,
          errorCode: ERROR_CODES[outcome],
          durationMs: 10,
          occurredAt: "2026-12-01T00:00:01.000Z",
        });
      await toolCall("c1", "succeeded");
      await toolCall("c2", "failed");
      await toolCall("c3", "not_dispatched");
      await toolCall("c4", "succeeded", "r-inbox");
      await expect(
        observations.recordToolCall({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: "r-first" as never,
          toolCallId: "c5",
          tool: "",
          outcome: "succeeded",
          errorCode: null,
          durationMs: 1,
          occurredAt: "2026-12-01T00:00:01.000Z",
        }),
      ).rejects.toThrow();
      await expect(
        observations.recordToolCall({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: "r-first" as never,
          toolCallId: "c6",
          tool: "web_search",
          outcome: "failed",
          errorCode: "X".repeat(161),
          durationMs: 1,
          occurredAt: "2026-12-01T00:00:01.000Z",
        }),
      ).rejects.toThrow();
      const firstText = (firstTextAt: string) =>
        observations.recordFirstText({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: "r-first" as never,
          firstTextAt,
        });
      await firstText("2026-12-01T00:00:01.500Z");
      await firstText("2026-12-01T00:00:03.000Z");
      await expect(firstText("2026-12-01 00:00:01")).rejects.toThrow();
      await metrics.recordReleaseStart({
        ownerId: "o",
        agentId: "a",
        release: "2026-12-05-c444444444444",
        startedAt: "2026-12-05T00:00:00.000Z",
      });
      const stop = (ownerId: string, agentId: string, runId: string) =>
        metrics.recordOwnerStop({ ownerId, agentId, runId, stoppedAt: "2026-12-05T00:00:01.000Z" });
      await stop("o", "a", "r-first");
      await stop("o", "a", "r-first");
      await stop("o", "a", "r-other");
      await stop("o", "a", "r-missing");
      const facts = await metrics.readFacts({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      expect(
        facts.runs.map(({ id, firstTextAt, toolCalls, toolFailures, stopped }) => ({
          id,
          firstTextAt,
          toolCalls,
          toolFailures,
          stopped,
        })),
      ).toEqual([
        {
          id: "r-first",
          firstTextAt: "2026-12-01T00:00:01.500Z",
          toolCalls: 3,
          toolFailures: 1,
          stopped: true,
        },
        { id: "r-inbox", firstTextAt: null, toolCalls: 1, toolFailures: 0, stopped: false },
      ]);
      expect(facts.tools).toEqual([
        {
          runId: "r-first",
          toolCallId: "c1",
          tool: "web_search",
          outcome: "succeeded",
          errorCode: null,
          durationMs: 10,
          occurredAt: "2026-12-01T00:00:01.000Z",
        },
        {
          runId: "r-first",
          toolCallId: "c2",
          tool: "web_search",
          outcome: "failed",
          errorCode: "BROWSER_NAVIGATION_FAILED",
          durationMs: 10,
          occurredAt: "2026-12-01T00:00:01.000Z",
        },
        {
          runId: "r-first",
          toolCallId: "c3",
          tool: "web_search",
          outcome: "not_dispatched",
          errorCode: "TOOL_REJECTED_BEFORE_RUN",
          durationMs: 10,
          occurredAt: "2026-12-01T00:00:01.000Z",
        },
        {
          runId: "r-inbox",
          toolCallId: "c4",
          tool: "web_search",
          outcome: "succeeded",
          errorCode: null,
          durationMs: 10,
          occurredAt: "2026-12-01T00:00:01.000Z",
        },
      ]);
      expect(facts.recordingStarts).toEqual({
        ownerStops: "2026-12-05T00:00:00.000Z",
        toolCalls: "2026-12-01T00:00:01.000Z",
      });
      const other = await metrics.readFacts({
        ownerId: "o2",
        agentId: "a2",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      expect(other.runs.map((run) => run.stopped)).toEqual([false]);
      expect(other.tools).toEqual([]);
      expect(schemaCatalog.map((entry) => entry.table)).toEqual(
        expect.arrayContaining([
          "tool_call_observations",
          "run_first_text_observations",
          "owner_run_stops",
          "developer_recording_starts",
        ]),
      );
      expect(
        schemaCatalog.find((entry) => entry.table === "tool_call_observations")?.lifecycle,
      ).toContain("the error code the tool returned");
    } finally {
      await repository.close();
    }
  });
});

describe("[ADR-0327] one run read for the developer run page", () => {
  it("reads one run's calls in order with their tokens and parts, its tools, approvals and when each summary first appeared", async () => {
    const { repository, databasePath } = await openSeeded();
    try {
      const database = openQualifiedDatabase(databasePath);
      try {
        database
          .prepare(
            `UPDATE model_request_parts SET parts = ?
              WHERE owner_id = 'o' AND invocation_id = 'call-in'`,
          )
          .run(
            JSON.stringify([
              ["tools", "tool", "web_search", 40, "d-tool"],
              ["summary", "summary", "压缩摘要", 30, "d-summary"],
              ["nowhere", "x", "x", 1, "d-bad"],
            ]),
          );
        database
          .prepare(
            `INSERT INTO model_request_tool_loading (owner_id, agent_id, run_id, invocation_id,
               opening, deferred, appended, reloads)
             VALUES ('o', 'a', 'r-first', 'call-in', '["web_search"]', '[["calendar_read",300]]', 0, 2)`,
          )
          .run();
      } finally {
        database.close();
      }
      await repository.runObservations().recordToolCall({
        ownerId: "o" as never,
        agentId: "a" as never,
        runId: "r-first" as never,
        toolCallId: "c1",
        tool: "web_search",
        outcome: "succeeded",
        errorCode: null,
        durationMs: 700,
        occurredAt: "2026-12-01T00:00:04.000Z",
      });
      for (const [toolCallId, tool, occurredAt] of [
        ["u1", "calendar_read", "2026-11-20T00:00:00.000Z"],
        ["u2", "calendar_read", "2026-11-20T00:00:01.000Z"],
        ["u3", "browser_open", "2026-10-20T00:00:00.000Z"],
      ] as const)
        await repository.runObservations().recordToolCall({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: "r-inbox" as never,
          toolCallId,
          tool,
          outcome: "succeeded",
          errorCode: null,
          durationMs: 1,
          occurredAt,
        });
      const metrics = repository.developerMetrics();
      const run = await metrics.readRun({ ownerId: "o", agentId: "a", runId: "r-first" });
      expect(run).toMatchObject({ id: "r-first", createdAt: SINCE, answerRef: null });
      expect(run?.calls.map((call) => [call.invocationId, call.status, call.startedAt])).toEqual([
        ["call-in", "settled", "2026-12-01T00:00:01.000Z"],
        ["call-lost", "unknown", "2026-12-01T00:00:05.000Z"],
      ]);
      expect(run?.calls[0]).toMatchObject({
        purpose: "chat",
        firstChunkAt: "2026-12-01T00:00:03.500Z",
        inputTokens: 2000,
        outputTokens: 50,
        cacheReadTokens: 1500,
        costMicros: 10,
        parts: [
          { section: "tools", kind: "tool", name: "web_search", weight: 40, digest: "d-tool" },
          {
            section: "summary",
            kind: "summary",
            name: "压缩摘要",
            weight: 30,
            digest: "d-summary",
          },
        ],
        toolLoading: {
          opening: ["web_search"],
          deferred: [{ name: "calendar_read", weight: 300 }],
          appended: false,
          reloads: 2,
        },
      });
      expect(run?.sizeSamples).toEqual([
        expect.objectContaining({ definitionWeight: 40, otherWeight: 31, inputTokens: 2000 }),
      ]);
      expect(run?.toolRuns).toEqual({ calendar_read: 1 });
      expect(run?.calls[1]).toMatchObject({
        inputTokens: null,
        reasonCode: "provider_unresolved",
        costMicros: null,
        parts: null,
        toolLoading: null,
      });
      expect(run?.tools).toEqual([
        {
          toolCallId: "c1",
          tool: "web_search",
          outcome: "succeeded",
          errorCode: null,
          durationMs: 700,
          occurredAt: "2026-12-01T00:00:04.000Z",
        },
      ]);
      expect(run?.approvals.map((approval) => approval.status).sort()).toEqual([
        "approved",
        "denied",
      ]);
      expect(run?.summariesFirstSeen).toEqual([
        { digest: "d-summary", at: "2026-12-01T00:00:01.000Z" },
      ]);
      await expect(
        metrics.readRun({ ownerId: "o", agentId: "a", runId: "r-other" }),
      ).resolves.toBeNull();
      await expect(metrics.readRun({ ownerId: "o", agentId: "a", runId: "" })).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });
});

describe("scroll hitches the owner's App reported", () => {
  const report = (entries: unknown[]) => ({
    ownerId: "o",
    agentId: "a",
    receivedAt: "2026-12-12T08:10:00.000Z",
    platform: "ios" as const,
    appVersion: "2026.1212.1",
    appBuild: "490",
    osVersion: "26.1",
    entries: entries as never,
  });
  const chat = {
    entryId: "scroll-app-chat-01",
    source: "app",
    screen: "chat",
    periodStart: "2026-12-12T08:00:00.000Z",
    periodEnd: "2026-12-12T08:00:04.000Z",
    scrollMs: 4000,
    hitchMs: 18,
    hitchRatioMsPerS: 4.5,
  };
  const day = {
    entryId: "scroll-metrickit-01",
    source: "metrickit",
    screen: null,
    periodStart: "2026-12-11T00:00:00.000Z",
    periodEnd: "2026-12-12T00:00:00.000Z",
    scrollMs: null,
    hitchMs: null,
    hitchRatioMsPerS: 6.2,
  };

  it("keeps each stretch once, with the App's version, and only for its owner", async () => {
    const { repository, databasePath } = await openSeeded();
    try {
      const metrics = repository.developerMetrics();
      expect(await metrics.recordAppScroll(report([chat, day]))).toBe(2);
      expect(await metrics.recordAppScroll(report([chat]))).toBe(0);
      const database = openQualifiedDatabase(databasePath);
      try {
        expect(
          database
            .prepare(
              `SELECT owner_id AS ownerId, entry_id AS entryId, source, screen, scroll_ms AS scrollMs,
                      hitch_ms AS hitchMs, hitch_ratio_ms_per_s AS ratio, app_build AS build
                 FROM app_scroll_hitches ORDER BY entry_id`,
            )
            .all(),
        ).toEqual([
          {
            ownerId: "o",
            entryId: "scroll-app-chat-01",
            source: "app",
            screen: "chat",
            scrollMs: 4000,
            hitchMs: 18,
            ratio: 4.5,
            build: "490",
          },
          {
            ownerId: "o",
            entryId: "scroll-metrickit-01",
            source: "metrickit",
            screen: null,
            scrollMs: null,
            hitchMs: null,
            ratio: 6.2,
            build: "490",
          },
        ]);
      } finally {
        database.close();
      }
      expect(schemaCatalog.map((entry) => entry.table)).toContain("app_scroll_hitches");
      const window = {
        ownerId: "o",
        agentId: "a",
        since: "2026-12-12T00:00:00.000Z",
        until: "2026-12-13T00:00:00.000Z",
        spendSince: "2026-12-01T00:00:00.000Z",
        actionsSince: SINCE,
      };
      expect((await metrics.readFacts(window)).appScrolls).toEqual([
        {
          source: "metrickit",
          screen: null,
          periodStart: "2026-12-11T00:00:00.000Z",
          periodEnd: "2026-12-12T00:00:00.000Z",
          scrollMs: null,
          hitchMs: null,
          hitchRatioMsPerS: 6.2,
          platform: "ios",
          appVersion: "2026.1212.1",
          appBuild: "490",
        },
        {
          source: "app",
          screen: "chat",
          periodStart: "2026-12-12T08:00:00.000Z",
          periodEnd: "2026-12-12T08:00:04.000Z",
          scrollMs: 4000,
          hitchMs: 18,
          hitchRatioMsPerS: 4.5,
          platform: "ios",
          appVersion: "2026.1212.1",
          appBuild: "490",
        },
      ]);
      expect(
        (await metrics.readFacts({ ...window, since: "2026-12-12T00:00:01.000Z" })).appScrolls.map(
          (scroll) => scroll.source,
        ),
      ).toEqual(["app"]);
      expect(
        (await metrics.readFacts({ ...window, ownerId: "o2", agentId: "a2" })).appScrolls,
      ).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("refuses a stretch that ends before it starts, an unknown source or a ratio out of range", async () => {
    const { repository } = await openSeeded();
    try {
      const metrics = repository.developerMetrics();
      for (const bad of [
        { ...chat, periodEnd: "2026-12-12T07:59:59.000Z" },
        { ...chat, source: "guess" },
        { ...chat, hitchRatioMsPerS: -1 },
        { ...chat, hitchRatioMsPerS: 1001 },
        { ...chat, scrollMs: -5 },
      ])
        await expect(metrics.recordAppScroll(report([bad]))).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });
});

describe("call stacks of crashes and hangs the owner's App reported", () => {
  const report = (entries: unknown[]) => ({
    ownerId: "o",
    agentId: "a",
    receivedAt: "2026-12-12T08:10:00.000Z",
    platform: "ios" as const,
    appVersion: "2026.1212.1",
    appBuild: "490",
    osVersion: "26.1",
    entries: entries as never,
  });
  const stack =
    '{"callStackPerThread":true,"callStacks":[{"threadAttributed":true,"callStackRootFrames":[{"binaryName":"Himawari","offsetIntoBinaryTextSegment":123456,"sampleCount":9}]}]}';
  const hang = {
    entryId: "hang-1796716800-1796803200-0",
    kind: "hang",
    occurredAt: "2026-12-12T00:00:00.000Z",
    durationMs: 1800,
  };
  const stacks = (databasePath: string) => {
    const database = openQualifiedDatabase(databasePath);
    try {
      return database
        .prepare(
          "SELECT entry_id AS entryId, call_stack AS callStack FROM app_reports WHERE entry_id LIKE 'hang-%'",
        )
        .all();
    } finally {
      database.close();
    }
  };

  it("keeps the stack with the hang, and fills it in when a report sent earlier without one comes again", async () => {
    const { repository, databasePath } = await openSeeded();
    try {
      const metrics = repository.developerMetrics();
      expect(await metrics.recordAppReport(report([hang]))).toBe(1);
      expect(stacks(databasePath)).toEqual([{ entryId: hang.entryId, callStack: null }]);
      expect(await metrics.recordAppReport(report([{ ...hang, callStack: stack }]))).toBe(1);
      expect(
        await metrics.recordAppReport(report([{ ...hang, callStack: '{"other":true}' }])),
      ).toBe(0);
      expect(stacks(databasePath)).toEqual([{ entryId: hang.entryId, callStack: stack }]);
    } finally {
      await repository.close();
    }
  });

  it("refuses a stack on a report that is not a crash or hang, one that is not a JSON object, or one too long", async () => {
    const { repository } = await openSeeded();
    try {
      const metrics = repository.developerMetrics();
      for (const bad of [
        { ...hang, kind: "launch_to_usable", callStack: stack },
        { ...hang, callStack: "not json" },
        { ...hang, callStack: "[1]" },
        { ...hang, callStack: "" },
        { ...hang, callStack: `{"a":"${"x".repeat(65536)}"}` },
      ])
        await expect(metrics.recordAppReport(report([bad]))).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });
});

async function openBare() {
  const { database, directory: stateRoot } = await openMigrated();
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  database.pragma("foreign_keys = OFF");
  for (const [owner, agent] of [
    ["o", "a"],
    ["o2", "a2"],
  ]) {
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agent, owner);
  }
  return { repository, database };
}

type TestDatabase = ReturnType<typeof openQualifiedDatabase>;

function seedAccount(database: TestDatabase, runId: string): void {
  database
    .prepare(
      `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
         data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
       VALUES ('o', 'a', ?, 'run', ?, 'private', 0, 0, 'active', 0)`,
    )
    .run(`run:${runId}`, runId);
}

function seedAllocation(
  database: TestDatabase,
  runId: string,
  key: string,
  actual: number | null,
  at: string,
): void {
  database
    .prepare(
      `INSERT INTO model_budget_allocations (owner_id, agent_id, account_id, operation_key,
         model_ref, data_classification, estimated_cost_micros, actual_cost_micros, status,
         reserved_at, settled_at, observed_at, reason_code)
       VALUES ('o', 'a', ?, ?, 'm', 'private', 500000, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `run:${runId}`,
      key,
      actual,
      actual === null ? "unknown" : "settled",
      at,
      actual === null ? null : at,
      actual === null ? at : null,
      actual === null ? "provider_unresolved" : null,
    );
}

function seedCheckpoint(
  database: TestDatabase,
  runId: string,
  diagnostic: string,
  at: string,
): void {
  database
    .prepare(
      `INSERT INTO run_coordination_checkpoints (run_id, owner_id, agent_id, revision, phase,
         runtime_event_count, terminal_status, diagnostic_code, updated_at)
       VALUES (?, 'o', 'a', 1, 'failed', 0, 'failed', ?, ?)`,
    )
    .run(runId, diagnostic, at);
}

const NOTHING_USED = {
  wakes: [],
  stuckWakes: [],
  lastWakeAt: null,
  nextReview: null,
  missed: [],
  actions: [],
  lastActions: [],
  jobs: [],
  lastJobAt: null,
  undoneMemoryBatches: [],
  reconnects: [],
  proposals: [],
  skillTrials: [],
};

describe("machine load and feature use read for the developer server and feature pages", () => {
  it("folds minute samples into buckets: busiest CPU, lowest free disk and network per second, skipping counter resets", async () => {
    const { repository, database } = await openBare();
    database.close();
    try {
      const metrics = repository.developerMetrics();
      const sample = (minute: number, cpu: number, network: number, owner = "o") =>
        metrics.recordMachineSample({
          ownerId: owner,
          agentId: owner === "o" ? "a" : "a2",
          minute: new Date(Date.parse(SINCE) + minute * 60_000).toISOString(),
          processStartedAt: SINCE,
          release: "r",
          cpuPermille: cpu,
          memoryUsedBytes: 1,
          memoryTotalBytes: 8_000,
          serviceMemoryBytes: 100 + minute,
          diskFreeBytes: 1_000 - minute,
          diskTotalBytes: 2_000,
          databaseBytes: 50 + minute,
          networkReceivedBytes: network,
          networkSentBytes: network,
        });
      await sample(0, 100, 0);
      await sample(1, 300, 6_000);
      await sample(2, 200, 12_000);
      await sample(3, 900, 600);
      await sample(1, 999, 0, "o2");
      const machine = await metrics.readMachine({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: new Date(Date.parse(SINCE) + 4 * 60_000).toISOString(),
        bucketMinutes: 2,
      });
      expect(machine).toEqual({
        firstMinute: SINCE,
        sampledMinutes: 4,
        memoryTotalBytes: 8_000,
        diskTotalBytes: 2_000,
        buckets: [
          {
            at: SINCE,
            cpuPermille: 300,
            serviceMemoryBytes: 101,
            diskFreeBytes: 999,
            databaseBytes: 51,
            networkBytesPerSecond: 200,
          },
          {
            at: new Date(Date.parse(SINCE) + 2 * 60_000).toISOString(),
            cpuPermille: 900,
            serviceMemoryBytes: 103,
            diskFreeBytes: 997,
            databaseBytes: 53,
            networkBytesPerSecond: 200,
          },
        ],
      });
      await expect(
        metrics.readMachine({
          ownerId: "o",
          agentId: "a",
          since: SINCE,
          until: UNTIL,
          bucketMinutes: 1,
        }),
      ).rejects.toThrow();
      await expect(
        metrics.readMachine({
          ownerId: "o",
          agentId: "a",
          since: UNTIL,
          until: SINCE,
          bucketMinutes: 60,
        }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("reads broken connections, option proposals, and undone memory changes in the window", async () => {
    const { repository, database } = await openBare();
    try {
      const inside = "2026-12-03T00:00:00.000Z";
      const outside = "2026-11-20T00:00:00.000Z";
      const batch = (id: string, owner: string, undoneAt: string) =>
        database
          .prepare(
            `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts,
               started_at, finished_at, undone_at, source_run_id)
             VALUES (?, ?, ?, 'dream', 'completed', 1, ?, ?, ?, 'run-dream')`,
          )
          .run(id, owner, owner === "o" ? "a" : "a2", outside, outside, undoneAt);
      batch("b-in", "o", inside);
      batch("b-old", "o", outside);
      batch("b-other", "o2", inside);
      database
        .prepare(
          `INSERT INTO app_connections (owner_id, agent_id, name, tokens_ref, status, connected_at, updated_at)
           VALUES ('o', 'a', 'gmail', 't', 'needs_reconnect', ?, ?), ('o', 'a', 'github', 't2', 'connected', ?, ?)`,
        )
        .run(outside, inside, outside, outside);
      const proposal = (
        key: string,
        createdAt: string,
        superseded: boolean,
        outcome: string | null,
      ) =>
        database
          .prepare(
            `INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at)
             VALUES (?, 'o', 'a', 1, ?, ?)`,
          )
          .run(
            key,
            JSON.stringify({
              runId: `run-${key}`,
              createdAt,
              superseded,
              outcome: outcome ? { kind: outcome } : null,
            }),
            createdAt,
          );
      proposal("proposal:p-0000000001", inside, false, "accepted");
      proposal("proposal:p-0000000002", inside, true, null);
      proposal("proposal:p-0000000003", outside, false, null);
      proposal("proposal-run:x", inside, false, null);
      for (const [id, owner, createdAt] of [
        ["trial-in", "o", inside],
        ["trial-out", "o", outside],
        ["trial-other", "o2", inside],
      ] as const)
        database
          .prepare(
            `INSERT INTO skill_trials (id, owner_id, agent_id, name, source, content_ref, digest,
               plan_ref, evidence_ref, run_id, tool_call_id, state, created_at)
             VALUES (?, ?, 'a', 'expense-report', 'self_proposed', 'p', ?, 'p', 'p', 'run-sent', ?, 'running', ?)`,
          )
          .run(id, owner, "0".repeat(64), id, createdAt);
      for (const [arm, spent] of [
        ["candidate", 400],
        ["baseline", 300],
      ] as const)
        database
          .prepare(
            `INSERT INTO skill_trial_grades (trial_id, task_id, arm, grade_ref, spent_micros, graded_at)
             VALUES ('trial-in', 'task', ?, 'p', ?, ?)`,
          )
          .run(arm, spent, inside);
      database.close();
      const facts = await repository.developerMetrics().readFacts({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      expect(facts.usage).toEqual({
        ...NOTHING_USED,
        undoneMemoryBatches: [{ id: "b-in", kind: "dream", undoneAt: inside, runId: "run-dream" }],
        reconnects: [{ name: "gmail", since: inside }],
        proposals: [{ runId: "run-proposal:p-0000000001", createdAt: inside, outcome: "accepted" }],
        skillTrials: [
          {
            name: "expense-report",
            source: "self_proposed",
            state: "running",
            createdAt: inside,
            runId: "run-sent",
            spentMicros: 700,
          },
        ],
      });
    } finally {
      if (database.open) database.close();
      await repository.close();
    }
  });

  it("[ADR-0386] reads what woke the main thread, what is stuck, the next review and what was done for the owner", async () => {
    const { repository, database } = await openBare();
    try {
      const inside = "2026-12-03T00:00:00.000Z";
      const outside = "2026-11-20T00:00:00.000Z";
      database
        .prepare(
          "INSERT INTO main_threads (owner_id, agent_id, thread_id, created_at) VALUES ('o', 'a', 'main', ?)",
        )
        .run(outside);
      const wake = (
        id: string,
        kind: string,
        input: {
          thread?: string | null;
          fromOwner?: number;
          status?: string;
          outcome?: string | null;
          at?: string;
          owner?: string;
        } = {},
      ) =>
        database
          .prepare(
            `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref,
               source_version, external_content, from_owner, priority, thread_id, status, outcome,
               run_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, '1', 0, ?, 5, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.owner ?? "o",
            input.owner ? "a2" : "a",
            kind,
            `ref-${id}`,
            input.fromOwner ?? 0,
            input.thread ?? null,
            input.status ?? "done",
            input.outcome ?? null,
            `run-${id}`,
            input.at ?? inside,
            input.at ?? inside,
          );
      wake("e1-mail", "mail", { outcome: "silent" });
      wake("e2-review", "review", { thread: "main", outcome: "told" });
      wake("e3-owner", "owner_message", { thread: "main", fromOwner: 1 });
      wake("e3-yes", "approval_answer", { thread: "main", fromOwner: 1 });
      wake("e4-job", "subthread", { thread: "job" });
      wake("e5-old-stuck", "mail", { status: "failed", at: outside });
      wake("e6-other", "mail", { owner: "o2" });
      const review = (id: string, dueAt: string, status: string) =>
        database
          .prepare(
            `INSERT INTO main_thread_reviews (id, owner_id, agent_id, due_at, set_by, status,
               created_at, updated_at)
             VALUES (?, 'o', 'a', ?, 'launch', ?, ?, ?)`,
          )
          .run(id, dueAt, status, outside, outside);
      review("fired", "2026-12-02T00:00:00.000Z", "fired");
      review("next", "2026-12-09T23:00:00.000Z", "active");
      const missed = (id: string, at: string) =>
        database
          .prepare(
            `INSERT INTO missed_records (id, owner_id, agent_id, run_id, record_ref,
               quoted_messages, quoted_memories, created_at)
             VALUES (?, 'o', 'a', ?, 'p', 1, 0, ?)`,
          )
          .run(id, `run-${id}`, at);
      missed("missed-in", inside);
      missed("missed-old", outside);
      const action = (
        id: string,
        capability: string,
        input: { undoOf?: string; state?: string; error?: string; at?: string } = {},
      ) => {
        const at = input.at ?? inside;
        database
          .prepare(
            `INSERT INTO action_ledger (id, owner_id, agent_id, run_id, tool_call_id, thread_id,
               tool, capability_ref, detail, title, undo, state, basis, error_code, created_at,
               started_at, settled_at, undo_of)
             VALUES (?, 'o', 'a', ?, ?, 'main', 'tool', ?,
               '{"zh":"办了一件事","en":"did","ja":"した"}', NULL, 'program', ?, 'approved', ?, ?,
               ?, ?, ?)`,
          )
          .run(
            id,
            `run-${id}`,
            `call-${id}`,
            capability,
            input.state ?? "done",
            input.error ?? null,
            at,
            at,
            at,
            input.undoOf ?? null,
          );
      };
      action("a1-old", "mail.send", { at: outside });
      action("a2-file", "file.change");
      action("a3-undo", "file.change", {
        undoOf: "a2-file",
        state: "not_done",
        error: "UNDO_TARGET_CHANGED",
        at: "2026-12-04T00:00:00.000Z",
      });
      database.close();
      const facts = await repository.developerMetrics().readFacts({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      const plainWake = { reasonCode: null, createdAt: inside };
      const plainAction = {
        tool: "tool",
        detail: "办了一件事",
        title: null,
        basis: "approved",
      };
      expect(facts.usage).toEqual({
        ...NOTHING_USED,
        wakes: [
          {
            ...plainWake,
            id: "e1-mail",
            kind: "mail",
            runId: "run-e1-mail",
            status: "done",
            outcome: "silent",
          },
          {
            ...plainWake,
            id: "e2-review",
            kind: "review",
            runId: "run-e2-review",
            status: "done",
            outcome: "told",
          },
        ],
        stuckWakes: [
          {
            id: "e5-old-stuck",
            kind: "mail",
            runId: "run-e5-old-stuck",
            status: "failed",
            outcome: null,
            reasonCode: null,
            createdAt: outside,
          },
        ],
        lastWakeAt: inside,
        nextReview: { dueAt: "2026-12-09T23:00:00.000Z", status: "active" },
        missed: [{ runId: "run-missed-in", at: inside }],
        actions: [
          {
            ...plainAction,
            id: "a2-file",
            runId: "run-a2-file",
            capabilityRef: "file.change",
            state: "done",
            errorCode: null,
            undoOf: null,
            createdAt: inside,
          },
          {
            ...plainAction,
            id: "a3-undo",
            runId: "run-a3-undo",
            capabilityRef: "file.change",
            state: "not_done",
            errorCode: "UNDO_TARGET_CHANGED",
            undoOf: "a2-file",
            createdAt: "2026-12-04T00:00:00.000Z",
          },
        ],
        lastActions: [
          { capabilityRef: "file.change", runId: "run-a2-file", at: inside },
          { capabilityRef: "mail.send", runId: "run-a1-old", at: outside },
        ],
      });
    } finally {
      if (database.open) database.close();
      await repository.close();
    }
  });

  it("[ADR-0386] reads each background job with how long it worked, what it cost for sure and where it stopped", async () => {
    const { repository, database } = await openBare();
    try {
      const inside = "2026-12-03T00:00:00.000Z";
      const outside = "2026-11-20T00:00:00.000Z";
      const job = (
        thread: string,
        input: {
          status: string;
          at?: string;
          stuck?: string;
          approval?: string;
          title?: string;
        },
      ) =>
        database
          .prepare(
            `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
               opened_by_run_id, brief_ref, classification, status, created_at, updated_at, stuck_at,
               approval_run_id, title)
             VALUES (?, 'o', 'a', 'th', 'm', ?, 'run-parent', ?, 'private', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            thread,
            `key-${thread}`,
            `brief-${thread}`,
            input.status,
            input.at ?? inside,
            input.at ?? inside,
            input.stuck ?? null,
            input.approval ?? null,
            input.title ?? null,
          );
      job("done", { status: "returned", title: "比三家搬家公司的报价" });
      job("old-done", { status: "returned", at: outside });
      job("old-open", { status: "open", at: outside, stuck: inside, approval: "run-ask" });
      const round = (
        id: string,
        thread: string,
        status: string,
        from: string,
        to: string,
        spent: readonly (number | null)[],
        diagnostic: string | null = null,
      ) => {
        database
          .prepare(
            `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
               source_id, payload_ref, source_proof_ref, occurred_at)
             VALUES (?, 'o', 'a', ?, ?, 'schedule', 'source', 'p', 'proof', ?)`,
          )
          .run(`t-${id}`, thread, `key-${id}`, from);
        database
          .prepare(
            `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
               status, created_at, updated_at)
             VALUES (?, 'o', 'a', ?, 'session', ?, 0, ?, ?, ?)`,
          )
          .run(id, thread, `t-${id}`, status, from, to);
        seedAccount(database, id);
        spent.forEach((micros, index) => {
          seedAllocation(database, id, `${id}-${index}`, micros, from);
        });
        if (diagnostic) seedCheckpoint(database, id, diagnostic, to);
      };
      round(
        "round-1",
        "done",
        "failed",
        "2026-12-03T00:01:00.000Z",
        "2026-12-03T00:03:00.000Z",
        [100_000, null],
        "RUN_EXECUTION_DEADLINE_EXCEEDED",
      );
      round(
        "round-2",
        "done",
        "completed",
        "2026-12-03T00:04:00.000Z",
        "2026-12-03T00:04:30.000Z",
        [20_000],
      );
      round(
        "round-3",
        "old-done",
        "completed",
        "2026-12-03T00:05:00.000Z",
        "2026-12-03T00:06:00.000Z",
        [],
      );
      database.close();
      const facts = await repository.developerMetrics().readFacts({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        spendSince: MONTH,
        actionsSince: SINCE,
      });
      expect(facts.runs.map((run) => [run.id, run.subthreadTitle])).toEqual([
        ["round-1", "比三家搬家公司的报价"],
        ["round-2", "比三家搬家公司的报价"],
        ["round-3", "m"],
      ]);
      expect(facts.usage.jobs).toEqual([
        {
          threadId: "old-done",
          openedByRunId: "run-parent",
          title: null,
          briefRef: "brief-old-done",
          status: "returned",
          stuck: false,
          waitingApproval: false,
          overBudget: false,
          lastRunStatus: "completed",
          lastRunId: "round-3",
          runs: 1,
          cutOffRuns: 0,
          workedMs: 60_000,
          costMicros: 0,
          createdAt: outside,
        },
        {
          threadId: "old-open",
          openedByRunId: "run-parent",
          title: null,
          briefRef: "brief-old-open",
          status: "open",
          stuck: true,
          waitingApproval: true,
          overBudget: false,
          lastRunStatus: null,
          lastRunId: null,
          runs: 0,
          cutOffRuns: 0,
          workedMs: 0,
          costMicros: 0,
          createdAt: outside,
        },
        {
          threadId: "done",
          openedByRunId: "run-parent",
          title: "比三家搬家公司的报价",
          briefRef: "brief-done",
          status: "returned",
          stuck: false,
          waitingApproval: false,
          overBudget: false,
          lastRunStatus: "completed",
          lastRunId: "round-2",
          runs: 2,
          cutOffRuns: 1,
          workedMs: 150_000,
          costMicros: 120_000,
          createdAt: inside,
        },
      ]);
      expect(facts.usage.lastJobAt).toBe(inside);
    } finally {
      if (database.open) database.close();
      await repository.close();
    }
  });

  it("[ADR-0395] lists a round that made way with the background jobs, under the owner's words, and leaves out rounds that never did", async () => {
    const { repository, database } = await openBare();
    try {
      const minute = (at: number) => `2026-12-03T00:${String(at).padStart(2, "0")}:00.000Z`;
      const round = (id: string, status: string, from: number, to: number, setAside: boolean) => {
        database
          .prepare(
            `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
               source_id, payload_ref, source_proof_ref, occurred_at)
             VALUES (?, 'o', 'a', 'main', ?, 'user_message', ?, 'p', 'proof', ?)`,
          )
          .run(`t-${id}`, `key-${id}`, `said-${id}`, minute(from));
        database
          .prepare(
            `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
               status, created_at, updated_at)
             VALUES (?, 'o', 'a', 'main', 'session', ?, 0, ?, ?, ?)`,
          )
          .run(id, `t-${id}`, status, minute(from), minute(to));
        database
          .prepare(
            `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
               content_ref, classification, committed_at, run_id)
             VALUES (?, 'o', 'a', 'main', 0, ?, 'owner', ?, 'private', ?, NULL)`,
          )
          .run(`said-${id}`, from, `words-${id}`, minute(from));
        if (setAside)
          database
            .prepare(
              `INSERT INTO run_set_asides (run_id, owner_id, agent_id, thread_id, set_aside_at,
                 reason, after_sequence)
               VALUES (?, 'o', 'a', 'main', ?, 'owner_words', 1)`,
            )
            .run(id, minute(from));
      };
      round("slow-report", "completed", 1, 11, true);
      round("quick-mail", "completed", 2, 3, false);
      round("asks-first", "awaiting_approval", 4, 5, true);
      round("broke", "failed", 6, 7, true);
      round("broke-again", "completed", 8, 9, false);
      database
        .prepare(
          `INSERT INTO run_starts (run_id, owner_id, agent_id, waited_for_run_id, started_at)
           VALUES ('quick-mail', 'o', 'a', 'slow-report', '2026-12-03T00:02:03.000Z')`,
        )
        .run();
      const metrics = repository.developerMetrics();
      const usage = async () =>
        (
          await metrics.readFacts({
            ownerId: "o",
            agentId: "a",
            since: SINCE,
            until: UNTIL,
            spendSince: MONTH,
            actionsSince: SINCE,
          })
        ).usage;
      const first = await usage();
      expect(
        first.jobs.map((job) => [
          job.lastRunId,
          job.briefRef,
          job.status,
          job.waitingApproval,
          job.workedMs,
        ]),
      ).toEqual([
        ["slow-report", "words-slow-report", "returned", false, 600_000],
        ["asks-first", "words-asks-first", "open", true, 60_000],
        ["broke", "words-broke", "failed", false, 60_000],
      ]);
      expect(first.lastJobAt).toBe(minute(6));
      database
        .prepare(
          `INSERT INTO run_retries (run_id, owner_id, agent_id, retry_of_run_id, message_id)
           VALUES ('broke-again', 'o', 'a', 'broke', 'said-broke')`,
        )
        .run();
      expect((await usage()).jobs.map((job) => job.lastRunId)).toEqual([
        "slow-report",
        "asks-first",
      ]);
      expect(
        await metrics.readRun({ ownerId: "o", agentId: "a", runId: "quick-mail" }),
      ).toMatchObject({
        startedAt: "2026-12-03T00:02:03.000Z",
        waitedFor: { runId: "slow-report", wordsRef: "words-slow-report" },
      });
      expect(
        await metrics.readRun({ ownerId: "o", agentId: "a", runId: "slow-report" }),
      ).toMatchObject({ startedAt: null, waitedFor: null });
    } finally {
      if (database.open) database.close();
      await repository.close();
    }
  });
});

describe("[ADR-0351] how long one step of a Run takes, for the handover wait", () => {
  it("measures each step from the run's first model call or previous tool call to the next tool call or the answer", async () => {
    const { repository, databasePath } = await openSeeded();
    const database = openQualifiedDatabase(databasePath);
    database.pragma("foreign_keys = OFF");
    try {
      const event = (runId: string, owner: string, sequence: number, type: string, at: string) =>
        database
          .prepare(
            `INSERT INTO trace_events (id, owner_id, agent_id, session_id, thread_id, run_id,
               sequence, event_type, classification, occurred_at, recorded_at)
             VALUES (?, ?, ?, 'session', NULL, ?, ?, ?, 'private', ?, ?)`,
          )
          .run(
            `${runId}-${sequence}`,
            owner,
            owner === "o" ? "a" : "a2",
            runId,
            sequence,
            type,
            at,
            at,
          );
      event("r-first", "o", 1, "runtime.model_started", "2026-12-01T00:00:00.000Z");
      event("r-first", "o", 2, "runtime.message", "2026-12-01T00:00:01.000Z");
      event("r-first", "o", 3, "runtime.tool_intent", "2026-12-01T00:00:04.000Z");
      event("r-first", "o", 4, "runtime.model_started", "2026-12-01T00:00:06.000Z");
      event("r-first", "o", 5, "runtime.tool_intent", "2026-12-01T00:00:14.000Z");
      event("r-first", "o", 6, "runtime.model_started", "2026-12-01T00:00:15.000Z");
      event("r-first", "o", 7, "runtime.completed", "2026-12-01T00:00:17.000Z");
      event("r-before", "o", 1, "runtime.model_started", "2026-11-30T23:59:59.999Z");
      event("r-before", "o", 2, "runtime.completed", "2026-12-01T00:10:00.000Z");
      event("r-other", "o2", 1, "runtime.model_started", "2026-12-02T00:00:00.000Z");
      event("r-other", "o2", 2, "runtime.completed", "2026-12-02T00:10:00.000Z");
    } finally {
      database.close();
    }
    try {
      const metrics = repository.developerMetrics();
      const read = (quantile: number) =>
        metrics.readStepDuration({
          ownerId: "o",
          agentId: "a",
          since: SINCE,
          until: UNTIL,
          quantile,
        });
      await expect(read(0.99)).resolves.toEqual({ samples: 3, quantileMs: 10_000 });
      await expect(read(0.5)).resolves.toEqual({ samples: 3, quantileMs: 4_000 });
      await expect(
        metrics.readStepDuration({
          ownerId: "o",
          agentId: "a",
          since: "2026-12-05T00:00:00.000Z",
          until: UNTIL,
          quantile: 0.99,
        }),
      ).resolves.toEqual({ samples: 0, quantileMs: null });
      await expect(
        metrics.readStepDuration({
          ownerId: "o",
          agentId: "a",
          since: UNTIL,
          until: SINCE,
          quantile: 0.99,
        }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });
});
