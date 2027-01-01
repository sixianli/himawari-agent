import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TrialRecord, UnfinishedTrial } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, schemaCatalog } from "../src/index.ts";
import { SqliteTrialOperations } from "../src/sqlite-trial-operations.ts";
import { callByName } from "./support/call-by-name.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const OWNER = "owner-trials";
const AGENT = "agent-trials";
const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T01:00:00.000Z";
const scope = { ownerId: OWNER, agentId: AGENT };
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function open() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-trials-"));
  directories.push(directory);
  const file = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  for (const ref of ["skill-1", "detail-1", "detail-2", "file-1"])
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
         VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'fixture', 'fixture-key',
           'active', ?, 'application/json')`,
      )
      .run(ref, OWNER, AGENT, T0);
  for (const id of ["trial-1", "trial-2"])
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, status, revision, created_at, updated_at,
           origin)
         VALUES (?, ?, ?, 'open', 0, ?, ?, 'think')`,
      )
      .run(id, OWNER, AGENT, T0, T0);
  const operations = callByName(
    new SqliteTrialOperations(
      database,
      (code, message) => {
        throw new Error(`${code} ${message}`);
      },
      () => undefined,
    ),
  );
  const run = <T>(operation: string, input: Record<string, unknown> = {}) =>
    operations.execute(`trial.${operation}`, { ...scope, ...input }) as T;
  return { database, run };
}

const wanted = {
  threadId: "trial-1",
  kind: "skill",
  subjectRef: "expense-report",
  subjectVersion: "abc",
  skillName: "expense-report",
  skillRef: "skill-1",
  startedAt: T0,
  givenFiles: [
    { path: "in/a.txt", sha256: "b".repeat(64), contentRef: "file-1" },
    { path: "in/gone.txt", sha256: null, contentRef: null },
  ],
};
const action = {
  threadId: "trial-1",
  runId: "run-1",
  toolCallId: "call-1",
  step: "",
  tool: "mail_send",
  detailRef: "detail-1",
  recordedAt: T0,
};

describe("trials", () => {
  it("keeps what a trial was for, what it only wrote down and what it made", async () => {
    const { database, run } = await open();
    try {
      const started = run<TrialRecord>("start", wanted);
      expect(started).toEqual({
        ...wanted,
        givenFiles: undefined,
        skillReadAt: null,
        ending: null,
        filesTruncated: false,
        settledAt: null,
        draftDroppedAt: null,
      });
      expect(run("start", { ...wanted, startedAt: T1 })).toEqual(started);
      run("start", { ...wanted, threadId: "trial-2", skillName: null, skillRef: null });
      run("noteSkillRead", { threadId: "trial-1", now: T0 });
      run("noteSkillRead", { threadId: "trial-1", now: T1 });
      run("recordAction", action);
      run("recordAction", { ...action, detailRef: "detail-2" });
      run("recordAction", { ...action, step: "second", detailRef: "detail-2" });
      expect(run("listActions", { threadId: "trial-1" })).toEqual([
        { ...action, threadId: undefined },
        { ...action, threadId: undefined, step: "second", detailRef: "detail-2" },
      ]);
      const files = [
        {
          path: "out/report.md",
          kind: "created",
          sizeBytes: 9,
          sha256: "a".repeat(64),
          contentRef: "file-1",
        },
      ];
      const settled = run<TrialRecord>("settle", {
        threadId: "trial-1",
        ending: "returned",
        files,
        filesTruncated: false,
        now: T1,
      });
      expect(settled).toMatchObject({ ending: "returned", settledAt: T1, skillReadAt: T0 });
      expect(run("listFiles", { threadId: "trial-1" })).toEqual(files);
      expect(run("listGivenFiles", { threadId: "trial-1" })).toEqual(wanted.givenFiles);
      expect(
        run<TrialRecord[]>("listBySubject", { kind: "skill", subjectRef: "expense-report" }).map(
          ({ threadId }) => threadId,
        ),
      ).toEqual(["trial-1", "trial-2"]);
    } finally {
      database.close();
    }
  });

  it("REVERSE: a settled trial takes nothing more, and one thread cannot be two trials", async () => {
    const { database, run } = await open();
    try {
      run("start", wanted);
      expect(() => run("start", { ...wanted, subjectVersion: "def" })).toThrow("PORT_CONFLICT");
      expect(() => run("recordAction", { ...action, threadId: "trial-2" })).toThrow(
        "PORT_NOT_FOUND",
      );
      const end = (ending: string) =>
        run<TrialRecord>("settle", {
          threadId: "trial-1",
          ending,
          files: [],
          filesTruncated: false,
          now: T1,
        });
      expect(() => end("whatever")).toThrow("PORT_INVALID_OPERATION");
      const settled = end("stopped");
      expect(end("returned")).toEqual(settled);
      expect(() => run("recordAction", action)).toThrow("PORT_CONFLICT");
      run("noteSkillRead", { threadId: "trial-1", now: T1 });
      expect(run<TrialRecord>("read", { threadId: "trial-1" }).skillReadAt).toBeNull();
      const other = { ownerId: "owner-other", agentId: "agent-other", threadId: "trial-1" };
      expect(run("read", other)).toBeUndefined();
      expect(run("listActions", other)).toEqual([]);
      expect(run("listFiles", other)).toEqual([]);
      expect(run("listRuns", other)).toEqual([]);
      expect(run("listGivenFiles", other)).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("tells a trial whose work is still going from one that is over", async () => {
    const { database, run } = await open();
    const work = () =>
      run<UnfinishedTrial[]>("listUnfinished").map(({ threadId, work }) => [threadId, work]);
    const event = database.prepare(
      `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
         external_content, from_owner, priority, thread_id, status, created_at, updated_at)
       VALUES ('event-1', ?, ?, 'trial', 'trial-1', '1', 0, 0, 5, 'trial-1', 'queued', ?, ?)`,
    );
    const eventIs = database.prepare("UPDATE inbox_events SET status = ?");
    try {
      database.pragma("foreign_keys = OFF");
      run("start", wanted);
      expect(work()).toEqual([["trial-1", "unqueued"]]);
      event.run(OWNER, AGENT, T0, T0);
      expect(work()).toEqual([["trial-1", "underway"]]);
      eventIs.run("running");
      expect(work()).toEqual([["trial-1", "underway"]]);
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES ('run-1', ?, ?, 'trial-1', 'session', 'trigger', 0, 'running', ?, ?)`,
        )
        .run(OWNER, AGENT, T0, T0);
      eventIs.run("done");
      expect(work()).toEqual([["trial-1", "underway"]]);
      database.prepare("UPDATE runs SET status = 'completed'").run();
      expect(work()).toEqual([["trial-1", "over"]]);
    } finally {
      database.close();
    }
  });

  it("forgets an old trial together with its contents, only once its draft is gone", async () => {
    const { database, run } = await open();
    const refs = () =>
      database.prepare("SELECT ref FROM payloads ORDER BY ref").pluck().all() as string[];
    const expire = () => run<number>("expire", { settledBefore: T1, limit: 10 });
    try {
      run("start", wanted);
      run("recordAction", action);
      run("noteDraftDropped", { threadId: "trial-1", now: T0 });
      expect(expire()).toBe(0);
      const contents = {
        path: "a.md",
        kind: "created",
        sizeBytes: 1,
        sha256: null,
        contentRef: "file-1",
      };
      const ending = { ending: "returned", files: [contents], filesTruncated: true };
      run("settle", { threadId: "trial-1", ...ending, now: T0 });
      expect(expire()).toBe(0);
      expect(run<UnfinishedTrial[]>("listUnfinished")).toHaveLength(1);
      run("noteDraftDropped", { threadId: "trial-1", now: T1 });
      expect(run<UnfinishedTrial[]>("listUnfinished")).toEqual([]);
      expect(run<number>("expire", { settledBefore: T0, limit: 10 })).toBe(0);
      expect(refs()).toEqual(["detail-1", "detail-2", "file-1", "skill-1"]);
      expect(expire()).toBe(1);
      expect(refs()).toEqual(["detail-2"]);
      expect(run("read", { threadId: "trial-1" })).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("catalogs every table the migration creates", async () => {
    const { database } = await open();
    try {
      const created = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'trial%'")
        .pluck()
        .all() as string[];
      expect(created.sort()).toEqual([
        "trial_actions",
        "trial_files",
        "trial_given_files",
        "trials",
      ]);
      expect(
        schemaCatalog
          .filter(({ productPort }) => productPort === "TrialStorePort")
          .map(({ table }) => table)
          .sort(),
      ).toEqual(created);
    } finally {
      database.close();
    }
  });
});
