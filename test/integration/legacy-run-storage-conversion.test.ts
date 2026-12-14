import {
  type ConversationHead,
  LegacyRunStorageConversion,
  type RunId,
  RunLogRetentionService,
  RuntimeHistoryService,
  ThreadForkService,
} from "@himawari-agent/application";
import { createThreadId, createTurnId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { ManualClock, DeterministicIdGenerator } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function toolTurn() {
  const turn = await runProductionTurn(
    {
      prompt: "帮我查一下东京的天气。",
      answer: "东京晴。",
      toolBatches: [[{ name: "weather", id: "call-tokyo", arguments: { city: "Tokyo" } }]],
      execute: () => ({
        outcome: "succeeded" as const,
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: "Tokyo: 晴",
      }),
      observe: true,
    },
    cleanups,
  );
  expect(turn.status).toBe("completed");
  return turn;
}

type Turn = Awaited<ReturnType<typeof toolTurn>>;

interface LegacyReference {
  readonly runId: RunId;
  readonly operationKey: string;
  readonly payloadRef: string;
  readonly dataClassification: "private";
}

function withDatabase<T>(
  turn: Turn,
  use: (database: ReturnType<typeof openQualifiedDatabase>) => T,
) {
  const database = openQualifiedDatabase(turn.databasePath);
  try {
    return use(database);
  } finally {
    database.close();
  }
}

function count(turn: Turn, sql: string, ...parameters: unknown[]): number {
  return withDatabase(turn, (database) =>
    Number(
      database
        .prepare(sql)
        .pluck()
        .get(...parameters),
    ),
  );
}

function artifacts(turn: Turn) {
  return turn.repository.runPayloadArtifactPort(turn.ownerId, turn.agentId, {
    product: turn.authority,
    lease: turn.lease,
  });
}

function history(turn: Turn) {
  return new RuntimeHistoryService({
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    clock: new ManualClock("2026-12-07T01:00:00.000Z"),
    ids: new DeterministicIdGenerator(),
    artifacts: artifacts(turn),
    payloads: turn.repository.payloadStore(turn.ownerId, turn.agentId),
    protector: turn.protector,
  });
}

function conversion(turn: Turn) {
  return new LegacyRunStorageConversion({
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    legacy: turn.repository.legacyRunStorage(),
    artifacts: artifacts(turn),
    payloads: turn.repository.payloadStore(turn.ownerId, turn.agentId),
    protector: turn.protector,
    ids: new DeterministicIdGenerator(),
  });
}

function retention(turn: Turn) {
  return new RunLogRetentionService({
    port: turn.repository.runLogRetention(),
    clock: new ManualClock("2026-12-07T01:00:00.000Z"),
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    authority: () => turn.authority,
    pause: async () => undefined,
  });
}

async function recorded(turn: Turn, runId: RunId = turn.runId) {
  const head = await artifacts(turn).conversationHead(runId);
  if (!head) throw new Error("conversation head missing");
  return { head, list: await artifacts(turn).readConversation(head) };
}

async function protectJson(turn: Turn, ref: string, value: unknown) {
  const payload = await turn.protector.protect({
    ownerId: turn.ownerId,
    agentId: turn.agentId,
    ref,
    dataClassification: "private",
    contentType: "application/json",
    plaintext: new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)),
    createdAt: "2026-12-07T00:30:00.000Z",
  });
  await turn.repository.payloadStore(turn.ownerId, turn.agentId).put(payload);
  return payload;
}

async function saveLegacySnapshot(
  turn: Turn,
  runId: RunId,
  manifest: unknown,
  name: string,
): Promise<LegacyReference> {
  const payload = await protectJson(turn, `legacy-snapshot-${name}`, manifest);
  const operationKey = `snapshot:${name}`;
  withDatabase(turn, (database) =>
    database
      .prepare(
        `INSERT INTO run_payload_artifacts (
          owner_id, agent_id, run_id, purpose, operation_key, payload_ref,
          content_digest, content_type, classification, created_at, history_sequence
        ) VALUES (?, ?, ?, 'runtime_history', ?, ?, ?, ?, ?, ?,
          (SELECT COALESCE(MAX(history_sequence), 0) + 1 FROM run_payload_artifacts WHERE run_id = ?))`,
      )
      .run(
        turn.ownerId,
        turn.agentId,
        runId,
        operationKey,
        payload.ref,
        payload.contentDigest,
        payload.contentType,
        payload.dataClassification,
        payload.createdAt,
        runId,
      ),
  );
  return { runId, operationKey, payloadRef: payload.ref, dataClassification: "private" };
}

function manifestOf(list: Awaited<ReturnType<typeof recorded>>["list"], extra: number[] = []) {
  const items = [
    ...list.items,
    ...extra.map((index) => list.items[index] as (typeof list.items)[0]),
  ];
  return {
    version: "pi-history.v1",
    entries: items.map((item) => ({
      runId: item.messageRunId,
      operationKey: item.operationKey,
      payloadRef: item.payloadRef,
      dataClassification: item.dataClassification,
    })),
    coveredRunIds: [...list.coveredRunIds],
  };
}

function forgetConversation(turn: Turn) {
  withDatabase(turn, (database) =>
    database.transaction(() => {
      database.prepare("DELETE FROM conversation_covered_runs").run();
      database.prepare("DELETE FROM conversation_heads").run();
      database.prepare("DELETE FROM conversation_items").run();
      database.prepare("DELETE FROM conversation_segments").run();
    })(),
  );
}

function copyRun(turn: Turn, runId: string, status: string, createdAt: string) {
  withDatabase(turn, (database) =>
    database.transaction(() => {
      database
        .prepare(
          `CREATE TEMP TABLE copied_trigger AS SELECT * FROM triggers
          WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)`,
        )
        .run(turn.runId);
      database
        .prepare("UPDATE copied_trigger SET id = ?, idempotency_key = ?, source_id = ?")
        .run(`trigger-${runId}`, `idempotency-${runId}`, `source-${runId}`);
      database.prepare("INSERT INTO triggers SELECT * FROM copied_trigger").run();
      database
        .prepare("CREATE TEMP TABLE copied_run AS SELECT * FROM runs WHERE id = ?")
        .run(turn.runId);
      database
        .prepare(
          "UPDATE copied_run SET id = ?, trigger_id = ?, status = ?, created_at = ?, updated_at = ?",
        )
        .run(runId, `trigger-${runId}`, status, createdAt, createdAt);
      database.prepare("INSERT INTO runs SELECT * FROM copied_run").run();
      database.prepare("DROP TABLE copied_trigger").run();
      database.prepare("DROP TABLE copied_run").run();
    })(),
  );
  return runId as RunId;
}

function foreignKeyProblems(turn: Turn) {
  return withDatabase(turn, (database) => database.pragma("foreign_key_check"));
}

describe("[ADR-0329] one-time conversion of old history snapshots", () => {
  it("turns an old whole snapshot into the conversation record and then removes the snapshot", async () => {
    const turn = await toolTurn();
    const before = await recorded(turn);
    const messages = (await history(turn).load(before.head, "private")).messages;
    const legacy = await saveLegacySnapshot(turn, turn.runId, manifestOf(before.list), "first");
    forgetConversation(turn);
    await expect(history(turn).load(legacy, "private")).rejects.toThrow(
      "RUNTIME_HISTORY_BASE_UNAVAILABLE",
    );

    await expect(conversion(turn).convert()).resolves.toEqual({
      snapshotsConverted: 1,
      snapshotsUnreadable: 0,
      forkPinsRepointed: 0,
      forkPinsDropped: 0,
    });
    const loaded = await history(turn).load(legacy, "private");
    expect(loaded.messages).toEqual(messages);
    expect([...loaded.coveredRunIds].sort()).toEqual([...before.list.coveredRunIds].sort());
    await expect(conversion(turn).convert()).resolves.toEqual({
      snapshotsConverted: 0,
      snapshotsUnreadable: 0,
      forkPinsRepointed: 0,
      forkPinsDropped: 0,
    });

    const purged = await retention(turn).purgeLegacy();
    expect(purged.artifacts).toBeGreaterThan(0);
    expect(
      count(
        turn,
        "SELECT count(*) FROM run_payload_artifacts WHERE substr(operation_key, 1, 9) = 'snapshot:'",
      ),
    ).toBe(0);
    expect(count(turn, "SELECT count(*) FROM payloads WHERE ref = ?", legacy.payloadRef)).toBe(0);
    expect((await history(turn).load(legacy, "private")).messages).toEqual(messages);
    expect(foreignKeyProblems(turn)).toEqual([]);
  });

  it("stores the opening a thread's later snapshot shares with its earlier one only once", async () => {
    const turn = await toolTurn();
    const before = await recorded(turn);
    const messages = (await history(turn).load(before.head, "private")).messages;
    const first = await saveLegacySnapshot(turn, turn.runId, manifestOf(before.list), "first");
    const secondRun = copyRun(turn, "run-legacy-second", "completed", "2026-12-07T00:40:00.000Z");
    const secondManifest = manifestOf(before.list, [0]);
    const second = await saveLegacySnapshot(
      turn,
      secondRun,
      { ...secondManifest, coveredRunIds: [...secondManifest.coveredRunIds, secondRun] },
      "second",
    );
    forgetConversation(turn);

    await expect(conversion(turn).convert()).resolves.toMatchObject({
      snapshotsConverted: 2,
      snapshotsUnreadable: 0,
    });
    const firstHead = (await recorded(turn, turn.runId)).head;
    const secondHead = (await recorded(turn, secondRun)).head;
    const segment = withDatabase(turn, (database) =>
      database
        .prepare(
          `SELECT parent_segment_id AS parent, parent_length AS parentLength,
            (SELECT count(*) FROM conversation_items WHERE segment_id = s.id) AS items
          FROM conversation_segments s WHERE id = ?`,
        )
        .get(secondHead.segmentId),
    );
    expect(segment).toEqual({
      parent: firstHead.segmentId,
      parentLength: before.list.items.length,
      items: 1,
    });
    expect((await history(turn).load(first, "private")).messages).toEqual(messages);
    const loadedSecond = await history(turn).load(second, "private");
    expect(loadedSecond.messages).toEqual([...messages, messages[0]]);
    expect(loadedSecond.coveredRunIds).toEqual(expect.arrayContaining([turn.runId, secondRun]));
    expect(foreignKeyProblems(turn)).toEqual([]);
  });

  it("points a forked thread at the converted record and drops a pin whose snapshot cannot be read", async () => {
    const turn = await toolTurn();
    const before = await recorded(turn);
    const messages = (await history(turn).load(before.head, "private")).messages;
    const legacy = await saveLegacySnapshot(turn, turn.runId, manifestOf(before.list), "first");
    const brokenRun = copyRun(turn, "run-legacy-broken", "completed", "2026-12-07T00:40:00.000Z");
    const broken = await saveLegacySnapshot(turn, brokenRun, "{not json", "broken");
    const source = withDatabase(turn, (database) =>
      database
        .prepare(
          `SELECT (SELECT id FROM turns WHERE run_id = ?) AS turnId,
            (SELECT max(sequence) FROM thread_messages WHERE thread_id = ?) AS watermark`,
        )
        .get(turn.runId, turn.threadId),
    ) as { turnId: string; watermark: number };
    const forks = new ThreadForkService({
      repository: turn.repository.threadRepository(),
      clock: new ManualClock("2026-12-07T00:50:00.000Z"),
      authority: () => turn.authority,
    });
    const pinned = async (name: string, reference: LegacyReference) => {
      const forked = await forks.fork({
        ownerId: turn.ownerId,
        agentId: turn.agentId,
        sourceThreadId: turn.threadId,
        sourceTurnId: createTurnId(source.turnId),
        sourceWatermark: source.watermark,
        targetThreadId: createThreadId(`thread-fork-${name}`),
        summaryRefs: ["production-turn-prompt"],
        policyRefs: [],
        idempotencyKey: `fork-${name}`,
        resultRef: "production-turn-prompt",
      });
      withDatabase(turn, (database) =>
        database
          .prepare("UPDATE thread_fork_lineage SET runtime_history_json = ? WHERE thread_id = ?")
          .run(
            JSON.stringify({
              reference,
              runState: { runId: reference.runId, status: "completed" },
            }),
            forked.thread.id,
          ),
      );
      return forked.thread.id;
    };
    const goodFork = await pinned("good", legacy);
    const brokenFork = await pinned("broken", broken);
    forgetConversation(turn);

    await expect(conversion(turn).convert()).resolves.toEqual({
      snapshotsConverted: 1,
      snapshotsUnreadable: 1,
      forkPinsRepointed: 1,
      forkPinsDropped: 1,
    });
    const pins = withDatabase(turn, (database) =>
      Object.fromEntries(
        (
          database
            .prepare(
              "SELECT thread_id AS threadId, runtime_history_json AS json FROM thread_fork_lineage",
            )
            .all() as { threadId: string; json: string | null }[]
        ).map((row) => [row.threadId, row.json === null ? null : JSON.parse(row.json)]),
      ),
    );
    expect(pins[brokenFork]).toBeNull();
    const repointed = pins[goodFork] as { reference: ConversationHead; runState: unknown };
    expect(repointed.runState).toEqual({ runId: turn.runId, status: "completed" });
    expect(repointed.reference).toMatchObject({
      runId: turn.runId,
      length: before.list.items.length,
      dataClassification: "private",
    });
    expect((await history(turn).load(repointed.reference, "private")).messages).toEqual(messages);
    await retention(turn).purgeLegacy();
    expect(
      count(
        turn,
        "SELECT count(*) FROM run_payload_artifacts WHERE run_id = ? AND operation_key = ?",
        brokenRun,
        broken.operationKey,
      ),
    ).toBe(1);
    expect(
      count(
        turn,
        "SELECT count(*) FROM run_payload_artifacts WHERE run_id = ? AND operation_key = ?",
        turn.runId,
        legacy.operationKey,
      ),
    ).toBe(0);
  });

  it("refuses to start while a run still waits on an old-format tool checkpoint", async () => {
    const turn = await toolTurn();
    const waiting = copyRun(
      turn,
      "run-waiting-v3",
      "awaiting_approval",
      "2026-12-07T00:40:00.000Z",
    );
    const payload = await protectJson(turn, "legacy-continuation", {
      version: "pi-tool-batch.v3",
      entries: [],
    });
    withDatabase(turn, (database) =>
      database
        .prepare(
          `INSERT INTO run_payload_artifacts (
            owner_id, agent_id, run_id, purpose, operation_key, payload_ref,
            content_digest, content_type, classification, created_at, history_sequence
          ) VALUES (?, ?, ?, 'trace', 'runtime-continuation:batch-1', ?, ?, ?, ?, ?, 0)`,
        )
        .run(
          turn.ownerId,
          turn.agentId,
          waiting,
          payload.ref,
          payload.contentDigest,
          payload.contentType,
          payload.dataClassification,
          payload.createdAt,
        ),
    );
    await expect(conversion(turn).convert()).rejects.toThrow(
      "LEGACY_CONTINUATION_PENDING run-waiting-v3",
    );
    withDatabase(turn, (database) =>
      database.prepare("UPDATE runs SET status = 'completed' WHERE id = ?").run(waiting),
    );
    await expect(conversion(turn).convert()).resolves.toMatchObject({ snapshotsConverted: 0 });
    await retention(turn).purgeLegacy();
    expect(count(turn, "SELECT count(*) FROM payloads WHERE ref = ?", payload.ref)).toBe(0);
  });
});
