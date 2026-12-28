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

const OWNER_ID = createOwnerId("owner-insights");
const AGENT_ID = createAgentId("agent-insights");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-11-02T00:00:00.000Z";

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

describe("reminder status follows what the owner did", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-insight-status-"));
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

    const markPushed = (...insightIds: string[]) => {
      const database = raw();
      for (const id of insightIds)
        database
          .prepare("UPDATE source_insights SET push_source_key = ? WHERE id = ?")
          .run(`proactive:push-${id}`, id);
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
      record,
      markPushed,
      statuses,
    };
  }

  it("undoing a finished reminder reopens it", async () => {
    const { repository, record, markPushed, statuses } = await fixture();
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
    } finally {
      await repository.close();
    }
  });

  it("a reply marks only the waiting reminder of that thread replied", async () => {
    const { repository, record, markPushed, statuses } = await fixture();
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
    } finally {
      await repository.close();
    }
  });
});
