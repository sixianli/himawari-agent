import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { WebPushOutboxItem } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-web-push");
const AGENT_ID = createAgentId("agent-web-push");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-10-26T12:00:00.000Z";
const T1 = "2026-10-26T12:01:00.000Z";
const T2 = "2026-10-26T12:06:00.000Z";

const item = (sourceKey: string, expiresAt = "2026-10-26T18:00:00.000Z"): WebPushOutboxItem => ({
  ...scope,
  sourceKey,
  kind: "reminder",
  sourceRef: sourceKey,
  threadId: null,
  createdAt: T0,
  expiresAt,
});

const seed = <T>(
  stateRoot: string,
  run: (database: ReturnType<typeof openQualifiedDatabase>) => T,
): T => {
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    return run(database);
  } finally {
    database.close();
  }
};

describe("[WP-2] push outbox storage", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function open() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-web-push-"));
    directories.push(stateRoot);
    const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    return { stateRoot, repository, store: repository.webPush() };
  }

  it("[WP-2] keeps one set of kinds per account: all on by default, each kind switched on its own", async () => {
    const { repository, store } = await open();
    try {
      expect(await store.readKinds(scope)).toEqual(["reminder", "approval", "run"]);
      expect(await store.setKind({ ...scope, kind: "run", enabled: false, now: T1 })).toEqual([
        "reminder",
        "approval",
      ]);
      expect(await store.readKinds(scope)).toEqual(["reminder", "approval"]);
      await expect(
        store.setKind({ ...scope, kind: "nope" as "run", enabled: true, now: T1 }),
      ).rejects.toThrow();
      expect(await store.setKind({ ...scope, kind: "run", enabled: true, now: T2 })).toEqual([
        "reminder",
        "approval",
        "run",
      ]);
      expect(await store.setKind({ ...scope, kind: "approval", enabled: false, now: T2 })).toEqual([
        "reminder",
        "run",
      ]);
    } finally {
      await repository.close();
    }
  });

  it("[WP-2] the migration that made kinds account-wide keeps a kind off when any device had it off", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-web-push-migrate-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    applyMigrations(database, migrations.slice(0, 70));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    const insert = database.prepare(
      `INSERT INTO web_push_subscriptions (id, owner_id, agent_id, endpoint, p256dh, auth, locale,
         device_label, notify_reminder, notify_approval, notify_run, state, failure_code,
         created_at, updated_at, last_delivered_at)
       VALUES (?, ?, ?, ?, 'k', 'a', 'zh-CN', 'd', ?, 1, ?, 'active', NULL, ?, ?, NULL)`,
    );
    insert.run("mac", OWNER_ID, AGENT_ID, "https://push.example/mac", 1, 0, T0, T0);
    insert.run("phone", OWNER_ID, AGENT_ID, "https://push.example/phone", 0, 1, T0, T1);
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(stateRoot, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });
    expect(
      database
        .prepare(
          "SELECT notify_reminder AS reminder, notify_approval AS approval, notify_run AS run FROM web_push_account_kinds",
        )
        .all(),
    ).toEqual([{ reminder: 0, approval: 1, run: 0 }]);
    database.close();
  });

  it("[WP-2] enqueues each source once and advances the cursor with it", async () => {
    const { repository, store } = await open();
    try {
      expect(await store.readCursor({ ...scope, source: "finished-runs" })).toBeNull();
      expect(
        await store.enqueue({
          ...scope,
          items: [item("reminder:r1:x"), item("reminder:r2:x")],
          cursor: { source: "finished-runs", value: "c-10" },
          now: T0,
        }),
      ).toBe(2);
      expect(
        await store.enqueue({
          ...scope,
          items: [item("reminder:r1:x")],
          cursor: { source: "finished-runs", value: "c-11" },
          now: T1,
        }),
      ).toBe(0);
      expect(await store.readCursor({ ...scope, source: "finished-runs" })).toBe("c-11");
      expect(
        (await store.listRecent({ ...scope, since: T0, limit: 50 })).map(
          ({ sourceKey }) => sourceKey,
        ),
      ).toEqual(["reminder:r1:x", "reminder:r2:x"]);
    } finally {
      await repository.close();
    }
  });

  it("[WP-2] prunes expired items with their attempts", async () => {
    const { stateRoot, repository, store } = await open();
    try {
      await store.enqueue({
        ...scope,
        items: [item("reminder:old:x", T0), item("reminder:new:x")],
        cursor: null,
        now: T0,
      });
      seed(stateRoot, (database) =>
        database
          .prepare(
            `INSERT INTO web_push_attempts (
              owner_id, agent_id, source_key, channel, push_type, subscription_id, status,
              attempts, next_attempt_at, last_code, updated_at
            ) VALUES (?, ?, 'reminder:old:x', 'apns', 'alert', 'apn_one', 'expired', 0, NULL, NULL, ?)`,
          )
          .run(OWNER_ID, AGENT_ID, T1),
      );
      expect(await store.prune({ ...scope, expiredBefore: T1, limit: 200 })).toBe(1);
      seed(stateRoot, (database) => {
        expect(database.prepare("SELECT count(*) FROM web_push_attempts").pluck().get()).toBe(0);
        expect(database.prepare("SELECT source_key FROM web_push_outbox").pluck().all()).toEqual([
          "reminder:new:x",
        ]);
      });
    } finally {
      await repository.close();
    }
  });

  it("[WP-11] keeps one feedback row per delivered notification, first reaction wins, and outlives the outbox", async () => {
    const { stateRoot, repository, store } = await open();
    try {
      await store.enqueue({
        ...scope,
        items: [
          item("reminder:r1:x", T1),
          { ...item("run:r9:completed", T1), kind: "run", threadId: "thread-9" },
          item("approval:a2", T1),
        ],
        cursor: null,
        now: T0,
      });
      const delivered = (sourceKey: string, tag: string, devices: number) =>
        seed(stateRoot, (database) =>
          database
            .prepare(
              `INSERT INTO web_push_feedback (
                owner_id, agent_id, source_key, tag, kind, source_ref, thread_id, channel,
                first_sent_at, devices, opened_at, dismissed_at, updated_at
              ) SELECT owner_id, agent_id, source_key, ?, kind, source_ref, thread_id, 'apns',
                  ?, ?, NULL, NULL, ?
                FROM web_push_outbox WHERE owner_id = ? AND agent_id = ? AND source_key = ?`,
            )
            .run(tag, T0, devices, T0, OWNER_ID, AGENT_ID, sourceKey),
        );
      delivered("reminder:r1:x", "tag-r1", 2);
      delivered("run:r9:completed", "tag-r9", 1);

      expect(
        await store.recordReactions({
          ...scope,
          reactions: [
            { tag: "tag-r1", reaction: "opened", occurredAt: T1 },
            { tag: "tag-r1", reaction: "opened", occurredAt: T2 },
            { tag: "tag-r9", reaction: "dismissed", occurredAt: "2026-10-26T11:00:00.000Z" },
            { tag: "tag-r9", reaction: "opened", occurredAt: "2026-10-27T00:00:00.000Z" },
            { tag: "tag-a2", reaction: "opened", occurredAt: T1 },
            { tag: "unknown", reaction: "opened", occurredAt: T1 },
          ],
          now: T2,
        }),
      ).toBe(3);
      expect(await store.prune({ ...scope, expiredBefore: T2, limit: 200 })).toBe(3);
      expect(await store.listFeedback({ ...scope, sentFrom: T0, limit: 50 })).toEqual([
        {
          sourceKey: "reminder:r1:x",
          tag: "tag-r1",
          kind: "reminder",
          sourceRef: "reminder:r1:x",
          threadId: null,
          channel: "apns",
          firstSentAt: T0,
          devices: 2,
          openedAt: T1,
          dismissedAt: null,
        },
        {
          sourceKey: "run:r9:completed",
          tag: "tag-r9",
          kind: "run",
          sourceRef: "run:r9:completed",
          threadId: "thread-9",
          channel: "apns",
          firstSentAt: T0,
          devices: 1,
          openedAt: T2,
          dismissedAt: T0,
        },
      ]);
      expect(await store.listFeedback({ ...scope, sentFrom: T1, limit: 50 })).toEqual([]);
      seed(stateRoot, (database) => {
        expect(database.prepare("SELECT count(*) FROM web_push_outbox").pluck().get()).toBe(0);
      });
    } finally {
      await repository.close();
    }
  });

  it("[WP-2] lists finished runs with a thread in finish order after a cursor", async () => {
    const { stateRoot, repository, store } = await open();
    await repository.payloadStore(OWNER_ID, AGENT_ID).put(
      await createReferenceAdapterSet().payloadProtector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref: "payload",
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode("hello"),
        createdAt: T0,
      }),
    );
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    try {
      database
        .prepare(
          `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
           VALUES ('thread-1', ?, ?, 1, 'open', ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, T0, T0);
      const run = (id: string, threadId: string | null, status: string, updatedAt: string) => {
        database
          .prepare(
            `INSERT INTO triggers (
              id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id,
              payload_ref, source_proof_ref, occurred_at
            ) VALUES (?, ?, ?, ?, ?, 'user_message', ?, 'payload', 'proof', ?)`,
          )
          .run(`trigger-${id}`, OWNER_ID, AGENT_ID, threadId, `key-${id}`, id, T0);
        database
          .prepare(
            `INSERT INTO runs (
              id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'session', ?, 1, ?, ?, ?)`,
          )
          .run(id, OWNER_ID, AGENT_ID, threadId, `trigger-${id}`, status, T0, updatedAt);
      };
      run("run-b", "thread-1", "completed", T1);
      run("run-a", "thread-1", "failed", T1);
      run("run-c", "thread-1", "cancelled", T1);
      run("run-d", "thread-1", "running", T1);
      run("run-e", null, "completed", T1);
      run("run-f", "thread-1", "completed", T2);
      database
        .prepare(
          `INSERT INTO run_coordination_checkpoints
            (run_id,owner_id,agent_id,revision,phase,runtime_event_count,terminal_status,diagnostic_code,updated_at)
           VALUES ('run-a',?,?,1,'failed',1,'failed','RUNTIME_TOOL_RESULT_UNKNOWN',?)`,
        )
        .run(OWNER_ID, AGENT_ID, T1);
      database
        .prepare(
          `INSERT INTO turns (id, owner_id, agent_id, thread_id, session_id, run_id, turn_index)
           VALUES ('turn-b', ?, ?, 'thread-1', 'session', 'run-b', 1)`,
        )
        .run(OWNER_ID, AGENT_ID);
      const message = (id: string, sequence: number, role: string, status: string, internal = 0) =>
        database
          .prepare(
            `INSERT INTO thread_messages (
              id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
              classification, committed_at, turn_id, run_id, message_status, internal
            ) VALUES (?, ?, ?, 'thread-1', 1, ?, ?, 'payload', 'private', ?, 'turn-b', 'run-b', ?, ?)`,
          )
          .run(id, OWNER_ID, AGENT_ID, sequence, role, T1, status, internal);
      message("asked-b", 1, "owner", "committed");
      message("said-b", 2, "agent", "committed");
      message("cut-b", 3, "agent", "partial");
      message("inner-b", 4, "agent", "committed", 1);
      const first = await store.listFinishedRuns({ ...scope, afterCursor: T0, limit: 2 });
      expect(first).toEqual([
        {
          runId: "run-a",
          threadId: "thread-1",
          status: "failed",
          resultUnconfirmed: true,
          startedBy: "user_message",
          answersOwner: false,
          replyMessageId: null,
          finishedAt: T1,
          cursor: `${T1}|run-a`,
        },
        {
          runId: "run-b",
          threadId: "thread-1",
          status: "completed",
          resultUnconfirmed: false,
          startedBy: "user_message",
          answersOwner: false,
          replyMessageId: "said-b",
          finishedAt: T1,
          cursor: `${T1}|run-b`,
        },
      ]);
      const next = await store.listFinishedRuns({
        ...scope,
        afterCursor: first[1]?.cursor ?? "",
        limit: 10,
      });
      expect(next.map(({ runId }) => runId)).toEqual(["run-f"]);
    } finally {
      database.close();
      await repository.close();
    }
  });
});
