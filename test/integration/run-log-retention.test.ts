import {
  type ConversationHead,
  RUN_LOG_RETENTION_DAYS,
  type RunId,
  RunLogRetentionService,
  runArtifactKey,
  runArtifactKind,
  RUN_ARTIFACT_KINDS,
  THREAD_EVENT_RETENTION_DAYS,
  ThreadCommandService,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const DAY_MS = 86_400_000;

async function toolTurn() {
  const turn = await runProductionTurn(
    {
      prompt: "帮我查一下东京和大阪的天气。",
      answer: "东京晴，大阪下雨。",
      toolBatches: [
        [{ name: "weather", id: "call-tokyo", arguments: { city: "Tokyo" } }],
        [{ name: "weather", id: "call-osaka", arguments: { city: "Osaka" } }],
      ],
      execute: (invocation) => ({
        outcome: "succeeded" as const,
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: `${(invocation.arguments as { city?: string }).city}: 天气数据`,
      }),
      observe: true,
    },
    cleanups,
  );
  expect(turn.status).toBe("completed");
  expect(turn.failure).not.toHaveBeenCalled();
  return turn;
}

type Turn = Awaited<ReturnType<typeof toolTurn>>;

function query<T>(turn: Turn, sql: string, ...parameters: unknown[]): T[] {
  const database = openQualifiedDatabase(turn.databasePath);
  try {
    return database.prepare(sql).all(...parameters) as T[];
  } finally {
    database.close();
  }
}

function count(turn: Turn, sql: string, ...parameters: unknown[]): number {
  return Number(Object.values(query<Record<string, number>>(turn, sql, ...parameters)[0] ?? {})[0]);
}

function endedAt(turn: Turn): number {
  return Date.parse(
    query<{ updatedAt: string }>(
      turn,
      "SELECT updated_at AS updatedAt FROM runs WHERE id = ?",
      turn.runId,
    )[0]?.updatedAt ?? "",
  );
}

function sweeper(turn: Turn, clock: ManualClock) {
  return new RunLogRetentionService({
    port: turn.repository.runLogRetention(),
    clock,
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    authority: () => turn.authority,
    pause: async () => undefined,
  });
}

async function readable(turn: Turn) {
  const decode = async (ref: string) => {
    const payload = await turn.repository
      .payloadStore(turn.ownerId, turn.agentId)
      .get(ref as never);
    if (!payload) throw new Error(`payload ${ref} is gone`);
    return new TextDecoder().decode(
      await turn.protector.unprotect({ ownerId: turn.ownerId, agentId: turn.agentId, payload }),
    );
  };
  const artifacts = turn.repository.runPayloadArtifactPort(turn.ownerId, turn.agentId, {
    product: turn.authority,
    lease: turn.lease,
  });
  const [head] = query<{ segmentId: string; length: number; classification: string }>(
    turn,
    `SELECT segment_id AS segmentId, length, classification FROM conversation_heads WHERE run_id = ?`,
    turn.runId,
  );
  if (!head) throw new Error("conversation head missing");
  const conversation = await artifacts.readConversation({
    runId: turn.runId as RunId,
    segmentId: head.segmentId,
    length: head.length,
    dataClassification: head.classification,
  } as ConversationHead);
  const answers = query<{ payloadRef: string }>(
    turn,
    `SELECT payload_ref AS payloadRef FROM run_payload_artifacts WHERE run_id = ? AND purpose = 'final_answer'`,
    turn.runId,
  );
  const snapshot = await turn.repository.threadRepository().readDetailSnapshot({
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    threadId: turn.threadId,
    afterSequence: 0,
    limit: 100,
  });
  return {
    conversation: await Promise.all(conversation.items.map((item) => decode(item.payloadRef))),
    answers: await Promise.all(answers.map((answer) => decode(answer.payloadRef))),
    messages: snapshot?.messages,
  };
}

function remainingKinds(turn: Turn) {
  return query<{ purpose: string; operationKey: string }>(
    turn,
    "SELECT purpose, operation_key AS operationKey FROM run_payload_artifacts WHERE run_id = ?",
    turn.runId,
  ).map((row) => runArtifactKind(row.purpose as never, row.operationKey));
}

describe("[ADR-0329] run logs expire by the registry's retention", () => {
  it("removes a finished turn's run logs after 14 days and keeps the conversation, answer and thread", async () => {
    const turn = await toolTurn();
    const before = await readable(turn);
    expect(before.conversation.length).toBeGreaterThanOrEqual(5);
    expect(before.answers).toHaveLength(1);
    const traceEvents = count(
      turn,
      "SELECT count(*) FROM trace_events WHERE run_id = ?",
      turn.runId,
    );
    expect(traceEvents).toBeGreaterThan(10);
    expect(
      remainingKinds(turn).some((kind) => kind && RUN_ARTIFACT_KINDS[kind].retention === "run_log"),
    ).toBe(true);
    const payloadsBefore = count(turn, "SELECT count(*) FROM payloads");
    const clock = new ManualClock(
      new Date(endedAt(turn) + (RUN_LOG_RETENTION_DAYS.normal - 1) * DAY_MS).toISOString(),
    );

    const early = await sweeper(turn, clock).sweep();
    expect(early.runs).toBe(0);
    expect(count(turn, "SELECT count(*) FROM trace_events WHERE run_id = ?", turn.runId)).toBe(
      traceEvents,
    );

    clock.advance(2 * DAY_MS);
    const swept = await sweeper(turn, clock).sweep();
    expect(swept.runs).toBe(1);
    expect(swept.traceEvents).toBe(traceEvents);
    expect(swept.unregisteredArtifacts).toBe(0);
    expect(count(turn, "SELECT count(*) FROM trace_events WHERE run_id = ?", turn.runId)).toBe(0);
    for (const kind of remainingKinds(turn)) {
      expect(kind).not.toBeNull();
      expect(RUN_ARTIFACT_KINDS[kind as keyof typeof RUN_ARTIFACT_KINDS].retention).not.toBe(
        "run_log",
      );
    }
    expect(count(turn, "SELECT count(*) FROM payloads")).toBe(payloadsBefore - swept.payloads);
    expect(swept.payloads).toBeGreaterThan(traceEvents / 2);
    expect(query(turn, "PRAGMA foreign_key_check")).toEqual([]);
    expect(await readable(turn)).toEqual(before);

    const again = await sweeper(turn, clock).sweep();
    expect(again.runs).toBe(0);
  });

  it("keeps a failed turn's run logs for 90 days", async () => {
    const turn = await toolTurn();
    const database = openQualifiedDatabase(turn.databasePath);
    database.prepare("UPDATE runs SET status = 'failed' WHERE id = ?").run(turn.runId);
    database.close();
    const clock = new ManualClock(
      new Date(endedAt(turn) + (RUN_LOG_RETENTION_DAYS.normal + 1) * DAY_MS).toISOString(),
    );
    expect((await sweeper(turn, clock).sweep()).runs).toBe(0);
    clock.set(
      new Date(endedAt(turn) + (RUN_LOG_RETENTION_DAYS.problem + 1) * DAY_MS).toISOString(),
    );
    expect((await sweeper(turn, clock).sweep()).runs).toBe(1);
    expect(count(turn, "SELECT count(*) FROM trace_events WHERE run_id = ?", turn.runId)).toBe(0);
  });

  it("keeps the tool output of a turn whose action can still be undone, and payloads another record still uses", async () => {
    const turn = await toolTurn();
    const artifacts = turn.repository.runPayloadArtifactPort(turn.ownerId, turn.agentId, {
      product: turn.authority,
      lease: turn.lease,
    });
    const payloads = turn.repository.payloadStore(turn.ownerId, turn.agentId);
    const [answer] = query<{ payloadRef: string }>(
      turn,
      "SELECT payload_ref AS payloadRef FROM run_payload_artifacts WHERE run_id = ? AND purpose = 'final_answer'",
      turn.runId,
    );
    const shared = await payloads.get(answer?.payloadRef as never);
    if (!shared) throw new Error("final answer payload missing");
    await artifacts.commit({
      runId: turn.runId as RunId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-tool-output", "call-tokyo"),
      payload: shared,
    });
    await artifacts.commit({
      runId: turn.runId as RunId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-tool-intent", "call-tokyo"),
      payload: shared,
    });
    const database = openQualifiedDatabase(turn.databasePath);
    database
      .prepare(`INSERT INTO action_ledger
        (id, owner_id, agent_id, run_id, tool_call_id, thread_id, tool, capability_ref, detail, undo, state, basis, created_at, started_at, settled_at)
        VALUES ('ledger-undoable', ?, ?, ?, 'call-tokyo', ?, 'weather', 'test.weather', ?, 'program', 'done', 'approved', ?, ?, ?)`)
      .run(
        turn.ownerId,
        turn.agentId,
        turn.runId,
        turn.threadId,
        JSON.stringify({ zh: "查天气", en: "weather", ja: "天気" }),
        "2026-12-07T00:00:00.000Z",
        "2026-12-07T00:00:00.000Z",
        "2026-12-07T00:00:00.000Z",
      );
    database.close();
    const clock = new ManualClock(
      new Date(endedAt(turn) + (RUN_LOG_RETENTION_DAYS.normal + 1) * DAY_MS).toISOString(),
    );
    const swept = await sweeper(turn, clock).sweep();
    expect(swept.runs).toBe(1);
    expect(remainingKinds(turn)).toContain("runtime-tool-output");
    expect(remainingKinds(turn)).not.toContain("runtime-tool-intent");
    expect(swept.payloadsStillReferenced).toBeGreaterThanOrEqual(1);
    expect((await readable(turn)).answers).toHaveLength(1);
    expect(query(turn, "PRAGMA foreign_key_check")).toEqual([]);
  });

  it("refuses to delete under a stale authority", async () => {
    const turn = await toolTurn();
    const clock = new ManualClock(
      new Date(endedAt(turn) + (RUN_LOG_RETENTION_DAYS.normal + 1) * DAY_MS).toISOString(),
    );
    const stale = new RunLogRetentionService({
      port: turn.repository.runLogRetention(),
      clock,
      ownerId: turn.ownerId,
      agentId: turn.agentId,
      authority: () => ({ ...turn.authority, fencingToken: turn.authority.fencingToken + 1 }),
    });
    await expect(stale.sweep()).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
    expect(
      count(turn, "SELECT count(*) FROM trace_events WHERE run_id = ?", turn.runId),
    ).toBeGreaterThan(0);
  });
});

interface StoredEvent {
  readonly sequence: number;
  readonly cursor: string;
}

function storedEvents(turn: Turn): StoredEvent[] {
  return query<StoredEvent>(
    turn,
    "SELECT cursor_sequence AS sequence, cursor FROM thread_gateway_events ORDER BY cursor_sequence",
  );
}

function ageEvents(turn: Turn, occurredAt: (position: number) => string): void {
  const database = openQualifiedDatabase(turn.databasePath);
  try {
    const age = database.prepare(
      "UPDATE thread_gateway_events SET occurred_at = ? WHERE cursor_sequence = ?",
    );
    for (const [position, { sequence }] of storedEvents(turn).entries())
      age.run(occurredAt(position), sequence);
  } finally {
    database.close();
  }
}

describe("change notices for the App are kept for a week", () => {
  const NOW = Date.parse("2026-12-30T00:00:00.000Z");
  const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

  it("removes notices older than 7 days, and a device that read a kept one continues from there", async () => {
    const turn = await toolTurn();
    const before = storedEvents(turn);
    expect(before.length).toBeGreaterThanOrEqual(4);
    ageEvents(turn, (position) =>
      position < 2 ? daysAgo(THREAD_EVENT_RETENTION_DAYS + 1) : daysAgo(1),
    );

    const swept = await sweeper(turn, new ManualClock(daysAgo(0))).sweep();

    expect(swept.threadEvents).toBe(2);
    expect(storedEvents(turn)).toEqual(before.slice(2));
    const threads = turn.repository.threadRepository();
    const resumed = await threads.listGatewayEvents(
      turn.ownerId,
      turn.agentId,
      before[2]?.cursor ?? null,
      1000,
    );
    expect(resumed.map(({ cursor }) => cursor)).toEqual(
      before.slice(3).map(({ cursor }) => cursor),
    );
    await expect(
      threads.listGatewayEvents(turn.ownerId, turn.agentId, before[0]?.cursor ?? null, 1000),
    ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
  });

  it("keeps the newest notice however old it is, so the next one gets a number nobody has seen", async () => {
    const turn = await toolTurn();
    const newest = storedEvents(turn).at(-1);
    ageEvents(turn, () => daysAgo(30));

    await sweeper(turn, new ManualClock(daysAgo(0))).sweep();

    expect(storedEvents(turn)).toEqual([newest]);
    const threads = turn.repository.threadRepository();
    const [resultRef = ""] = query<{ ref: string }>(
      turn,
      "SELECT result_ref AS ref FROM thread_command_receipts LIMIT 1",
    ).map(({ ref }) => ref);
    const thread = await threads.read(turn.ownerId, turn.agentId, turn.threadId);
    await new ThreadCommandService({
      repository: threads,
      clock: new ManualClock(daysAgo(0)),
      authority: () => turn.authority,
    }).setAnswerLocale({
      ownerId: turn.ownerId,
      agentId: turn.agentId,
      threadId: turn.threadId,
      expectedRevision: thread?.revision ?? 0,
      answerLocale: "ja",
      idempotencyKey: "locale-after-sweep",
      resultRef,
    });
    expect(storedEvents(turn).map(({ sequence }) => sequence)).toEqual([
      newest?.sequence,
      (newest?.sequence ?? 0) + 1,
    ]);
  });

  it("removes nothing while every notice is within the week", async () => {
    const turn = await toolTurn();
    const before = storedEvents(turn);
    ageEvents(turn, () => daysAgo(THREAD_EVENT_RETENTION_DAYS - 1));

    const swept = await sweeper(turn, new ManualClock(daysAgo(0))).sweep();

    expect(swept.threadEvents).toBe(0);
    expect(storedEvents(turn)).toEqual(before);
  });
});
