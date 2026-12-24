import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("thread artifact changes by run migration", () => {
  it("keeps every existing file version, accepts undo as a source, and records who deleted a file only together with when", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-artifact-changes-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === "thread_artifact_changes_by_run");
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    const at = "2026-12-15T09:11:39.000Z";
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES ('trigger', 'o', 'a', NULL, 'key', 'external_event', 'source', 'p', 'proof', ?)`,
      )
      .run(at);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES ('r', 'o', 'a', NULL, 'session', 'trigger', 0, 'completed', ?, ?)`,
      )
      .run(at, at);
    database.pragma("foreign_keys = ON");
    const insert = database.prepare(
      `INSERT INTO thread_artifacts (id, owner_id, agent_id, thread_id, run_id, tool_call_id, source,
        path, kind, media_type, size_bytes, sha256, version, copy_ref, overlapped, created_at, deleted_at)
       VALUES (?, 'o', 'a', 't', 'r', ?, ?, ?, 'web', 'text/html', 10, NULL, 1, 'copy', 0, ?, ?)`,
    );
    insert.run("kept", "c1", "bash", "yard.html", at, null);
    insert.run("gone", "c2", "write", "pvz.html", at, at);
    const before = database.prepare("SELECT * FROM thread_artifacts ORDER BY id").all();
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, index + 1), { snapshot });

    expect(
      database
        .prepare("SELECT * FROM thread_artifacts ORDER BY id")
        .all()
        .map((row) => {
          const { deleted_run_id, deleted_tool_call_id, ...rest } = row as Record<string, unknown>;
          expect([deleted_run_id, deleted_tool_call_id]).toEqual([null, null]);
          return rest;
        }),
    ).toEqual(before);

    const add = database.prepare(
      `INSERT INTO thread_artifacts (id, owner_id, agent_id, thread_id, run_id, tool_call_id, source,
        path, kind, media_type, size_bytes, sha256, version, copy_ref, overlapped, created_at,
        deleted_at, deleted_run_id, deleted_tool_call_id)
       VALUES (?, 'o', 'a', 't', 'r', ?, ?, 'pvz.html', 'web', 'text/html', 10, NULL, ?, 'copy', 0, ?, ?, ?, ?)`,
    );
    add.run("restored", "undo:1", "undo", 2, at, at, "r", "call:rm");
    expect(() => add.run("bad-source", "c3", "paste", 3, at, null, null, null)).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => add.run("half", "c4", "bash", 4, at, at, "r", null)).toThrow(/CHECK/);
    expect(() => add.run("no-time", "c5", "bash", 5, at, null, "r", "call:rm")).toThrow(/CHECK/);
    database.close();
    expect(schemaCatalog.find((entry) => entry.table === "thread_artifact_sources")).toMatchObject({
      productPort: "ThreadArtifactStorePort",
      deletion: "kept for the life of the database",
    });
  }, 30_000);
});
