import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const ownerId = createOwnerId("owner-voice-call-record");
const agentId = createAgentId("agent-voice-call-record");
const threadId = createThreadId("thread-voice-call-record");
const scope = { ownerId, agentId };
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-voice-call-record-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  await mkdir(path.join(stateRoot, "data"));
  const file = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(file);
  const at = "2026-11-30T23:00:00.000Z";
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
       VALUES (?, ?, ?, 0, 'open', ?, ?)`,
    )
    .run(threadId, ownerId, agentId, at, at);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now: () => at,
  });
  cleanups.push(() => repository.close());
  const store = repository.voiceCalls();
  return {
    store,
    ask: (callId: string, askedAt: string) => store.asked({ ...scope, callId, threadId, askedAt }),
    end: (callId: string, endedAt: string) =>
      store.ended({ ...scope, callId, endedAt, reason: "owner" }),
    written: () => {
      const database = openQualifiedDatabase(file);
      const calls = database
        .prepare(
          `SELECT id AS callId, ended_at AS endedAt, end_reason AS endReason
           FROM voice_calls ORDER BY asked_at`,
        )
        .all();
      database.close();
      return calls;
    },
  };
}

describe("what is written down about a call", () => {
  it("closes calls a restart cut off, and never reopens or rewrites an ended call", async () => {
    const s = await setup();
    expect(await s.ask("call-1", "2026-11-30T23:00:00.000Z")).toEqual({
      fresh: true,
      endReason: null,
    });
    expect(await s.ask("call-1", "2026-11-30T23:00:05.000Z")).toEqual({
      fresh: false,
      endReason: null,
    });
    await s.ask("call-2", "2026-11-30T23:01:00.000Z");
    await s.end("call-2", "2026-11-30T23:02:00.000Z");
    const endedAt = "2026-11-30T23:05:00.000Z";
    expect(await s.store.endLeftOver({ ...scope, endedAt })).toBe(1);
    await s.end("call-1", "2026-11-30T23:09:00.000Z");
    expect(await s.ask("call-1", "2026-11-30T23:10:00.000Z")).toEqual({
      fresh: false,
      endReason: "restarted",
    });
    expect(s.written()).toEqual([
      { callId: "call-1", endedAt, endReason: "restarted" },
      { callId: "call-2", endedAt: "2026-11-30T23:02:00.000Z", endReason: "owner" },
    ]);
    await expect(s.end("call-3", endedAt)).rejects.toThrow("Voice call is missing");
  });
});
