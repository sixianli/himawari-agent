import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-signals");
const AGENT_ID = createAgentId("agent-signals");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-11-02T00:00:00.000Z";
const SENT = "2026-11-02T00:10:00.000Z";
const OPENED = "2026-11-02T00:40:00.000Z";

const counts = {
  fetched: 1,
  skipped: 0,
  judged: 1,
  act: 1,
  know: 0,
  check: 0,
  ignore: 0,
  floorRaised: 0,
  pushed: 1,
};

describe("[ADR 0302] decision signals are history only", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-decision-signals-"));
    directories.push(stateRoot);
    const file = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(file);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    const insertPayload = database.prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
        encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
      ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
        'active', ?, 'text/plain')`,
    );
    for (const ref of ["content-1", "content-2"])
      insertPayload.run(ref, OWNER_ID, AGENT_ID, `sha256:${ref}`, T0);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    const raw = () => openQualifiedDatabase(file);

    const record = async (input: {
      readonly id: string;
      readonly checkedAt?: string;
      readonly verdict: "pushed" | "silent";
      readonly pushSourceKey?: string | null;
      readonly insights?: { id: string; threadId: string; contentRef: string }[];
      readonly repliedThreads?: { threadId: string; receivedAt: string }[];
    }) =>
      repository.proactive().record({
        ...scope,
        decision: {
          id: input.id,
          scenario: "gmail",
          checkedAt: input.checkedAt ?? T0,
          counts: input.verdict === "silent" ? { ...counts, act: 0, pushed: 0 } : counts,
          verdict: input.verdict,
          reasonCode: "fixture",
          pushSourceKey: input.pushSourceKey ?? null,
          costMicros: 0,
          durationMs: 1,
          ownerRating: null,
          ratedAt: null,
        },
        inputs: {
          ruleIds: [],
          sourceIds: [],
          floorHits: {},
          memoryInjected: false,
          memoryIds: [],
          usedMemoryIds: [],
          memoryByMail: {},
          memoryRecall: "off",
        },
        modelPayloads: [],
        processed: [],
        insights: (input.insights ?? []).map((insight) => ({
          ...insight,
          lastMessageId: `message-${insight.id}`,
          result: "act" as const,
          floorRaised: false,
          dueAt: null,
          priority: null,
          push: false,
        })),
        repliedThreads: input.repliedThreads ?? [],
        push: null,
        cursor: null,
      });

    const addFeedback = (sourceKey: string, tag: string) => {
      const database = raw();
      database
        .prepare(
          `INSERT INTO web_push_feedback (
            owner_id, agent_id, source_key, tag, kind, source_ref, thread_id, channel,
            first_sent_at, devices, opened_at, dismissed_at, updated_at
          ) VALUES (?, ?, ?, ?, 'reminder', 'insight', NULL, 'web_push', ?, 1, NULL, NULL, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, sourceKey, tag, SENT, SENT);
      database.close();
    };

    const markPushed = (...insightIds: string[]) => {
      const database = raw();
      for (const id of insightIds)
        database
          .prepare("UPDATE source_insights SET push_source_key = ? WHERE id = ?")
          .run(`proactive:push-${id}`, id);
      database.close();
    };

    const signals = () => {
      const database = raw();
      try {
        return database
          .prepare(
            `SELECT decision_id AS decisionId, signal, delay_ms AS delayMs, detail
             FROM decision_signals ORDER BY occurred_at, id`,
          )
          .all();
      } finally {
        database.close();
      }
    };
    const addEarlierSignal = () => {
      const database = raw();
      database
        .prepare(
          `INSERT INTO decision_signals (
            id, owner_id, agent_id, decision_id, signal, occurred_at, delay_ms, detail,
            source_ref, recorded_at
          ) VALUES ('signal-1', ?, ?, 'decision-1', 'opened', ?, 0, '{}', 'proactive:push-1', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, OPENED, OPENED);
      database.close();
    };
    const statuses = async () =>
      (
        await repository.proactive().listInsights({
          ...scope,
          statuses: ["open", "replied", "done", "muted"],
        })
      )
        .map(({ id, status }) => [id, status])
        .sort();
    return {
      repository,
      raw,
      record,
      addFeedback,
      markPushed,
      signals,
      addEarlierSignal,
      statuses,
    };
  }

  it("[negative] undoing a pushed reminder reopens it without writing a signal", async () => {
    const { repository, record, markPushed, signals, statuses } = await fixture();
    try {
      await record({
        id: "decision-1",
        verdict: "pushed",
        insights: [{ id: "insight-1", threadId: "thread-1", contentRef: "content-1" }],
      });
      markPushed("insight-1");
      const proactive = repository.proactive();
      await proactive.updateInsight({
        ...scope,
        insightId: "insight-1",
        status: "done",
        now: "2026-11-02T01:00:00.000Z",
      });
      expect(await statuses()).toEqual([["insight-1", "done"]]);
      await proactive.updateInsight({
        ...scope,
        insightId: "insight-1",
        status: "open",
        now: "2026-11-02T01:00:30.000Z",
      });
      expect(await statuses()).toEqual([["insight-1", "open"]]);
      expect(signals()).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("[negative] a reply marks the waiting reminder replied without writing a signal", async () => {
    const { repository, record, markPushed, signals, statuses } = await fixture();
    try {
      await record({
        id: "decision-1",
        verdict: "pushed",
        insights: [
          { id: "insight-1", threadId: "thread-1", contentRef: "content-1" },
          { id: "insight-2", threadId: "thread-2", contentRef: "content-2" },
        ],
      });
      markPushed("insight-1", "insight-2");
      await record({
        id: "decision-2",
        checkedAt: "2026-11-02T04:05:00.000Z",
        verdict: "silent",
        repliedThreads: [{ threadId: "thread-1", receivedAt: "2026-11-02T04:00:00.000Z" }],
      });
      expect(await statuses()).toEqual([
        ["insight-1", "replied"],
        ["insight-2", "open"],
      ]);
      expect(signals()).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("keeps earlier signals unchanged until the records they belong to are cleared", async () => {
    const { repository, raw, record, signals, addEarlierSignal } = await fixture();
    try {
      await record({ id: "decision-1", verdict: "pushed", pushSourceKey: "proactive:push-1" });
      addEarlierSignal();
      const database = raw();
      expect(() => database.prepare("UPDATE decision_signals SET delay_ms = 1").run()).toThrow(
        /DECISION_SIGNAL_IMMUTABLE/u,
      );
      expect(() => database.prepare("DELETE FROM decision_signals").run()).toThrow(
        /DECISION_SIGNAL_IMMUTABLE/u,
      );
      database.close();
      expect(signals()).toEqual([
        { decisionId: "decision-1", signal: "opened", delayMs: 0, detail: "{}" },
      ]);
      await repository.proactive().clearRecords({ ...scope, source: "gmail" });
      expect(signals()).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it.each([
    ["the Agent", "DELETE FROM agents WHERE id = ?", AGENT_ID],
    ["the whole account", "DELETE FROM owners WHERE id = ?", OWNER_ID],
  ])("removes earlier signals when %s is deleted", async (_name, statement, id) => {
    const { repository, raw, record, signals, addEarlierSignal } = await fixture();
    try {
      await record({ id: "decision-1", verdict: "pushed", pushSourceKey: "proactive:push-1" });
      addEarlierSignal();
      expect(signals()).toHaveLength(1);
      const database = raw();
      database.exec("DELETE FROM payloads");
      database.prepare(statement).run(id);
      database.close();
      expect(signals()).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("backfills opened signals from earlier push feedback, and only the opened ones", async () => {
    const { repository, raw, record, addFeedback, signals } = await fixture();
    try {
      await record({ id: "decision-1", verdict: "pushed", pushSourceKey: "proactive:push-1" });
      await record({ id: "decision-2", verdict: "pushed", pushSourceKey: "proactive:push-2" });
      addFeedback("proactive:push-1", "tag-1");
      addFeedback("proactive:push-2", "tag-2");
      const database = raw();
      database
        .prepare("UPDATE web_push_feedback SET opened_at = ? WHERE source_key = ?")
        .run(OPENED, "proactive:push-1");
      const migration = (await loadBundledMigrations()).find(
        (entry) => entry.name === "decision_signals",
      );
      const backfill = migration?.sql.slice(migration.sql.indexOf("INSERT INTO decision_signals"));
      expect(backfill).toBeDefined();
      database.exec(backfill as string);
      database.close();
      const rows = signals() as { detail: string }[];
      expect(rows.map((row) => ({ ...row, detail: JSON.parse(row.detail) }))).toEqual([
        {
          decisionId: "decision-1",
          signal: "opened",
          delayMs: 30 * 60_000,
          detail: { backfilled: true },
        },
      ]);
    } finally {
      await repository.close();
    }
  });
});
