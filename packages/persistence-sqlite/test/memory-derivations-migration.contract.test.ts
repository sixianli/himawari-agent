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

const directories: string[] = [];
const T0 = "2026-11-01T00:00:00.000Z";
const OWNER = "owner-derivation-migration";
const AGENT = "agent-derivation-migration";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("memory derivations migration", () => {
  it("turns the basis of old inferred changes into arrows and ignores other changes", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-derivation-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "memory_derivations");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    const insertMemory = database.prepare(
      `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at)
       VALUES (?, ?, ?, 2, 'active', 'payload-x', 'private', 0, 800, 'p', ?)`,
    );
    database.pragma("foreign_keys = OFF");
    for (const id of ["m-a", "m-b", "m-insight", "m-undone", "m-merged"])
      insertMemory.run(id, OWNER, AGENT, T0);
    database
      .prepare(
        `INSERT INTO memory_consolidation_runs (id, owner_id, agent_id, day, trigger_run_id,
          status, model_called, change_count, started_at)
         VALUES ('run-1', ?, ?, '2026-11-01', 'trigger', 'completed', 1, 3, ?)`,
      )
      .run(OWNER, AGENT, T0);
    const insertChange = database.prepare(
      `INSERT INTO memory_consolidation_changes (id, consolidation_id, owner_id, agent_id,
        memory_id, related_memory_id, action, before_revision, after_revision, created_at, undone_at)
       VALUES (?, 'run-1', ?, ?, ?, ?, ?, NULL, 2, ?, ?)`,
    );
    insertChange.run("run-1:c1", OWNER, AGENT, "m-insight", "m-a", "reflect", T0, null);
    insertChange.run(
      "run-1:c2",
      OWNER,
      AGENT,
      "m-undone",
      "m-a",
      "reflect",
      T0,
      "2026-11-02T00:00:00.000Z",
    );
    insertChange.run("run-1:c3", OWNER, AGENT, "m-merged", "m-b", "merge", T0, null);
    const insertBasis = database.prepare(
      "INSERT INTO memory_consolidation_change_basis (change_id, position, memory_id) VALUES (?, ?, ?)",
    );
    insertBasis.run("run-1:c1", 0, "m-a");
    insertBasis.run("run-1:c1", 1, "m-b");
    insertBasis.run("run-1:c2", 0, "m-a");
    insertBasis.run("run-1:c3", 0, "m-merged");
    insertBasis.run("run-1:c3", 1, "m-b");
    database.pragma("foreign_keys = ON");

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-derivations.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    const arrows = database
      .prepare(
        `SELECT downstream_memory_id AS downstream, downstream_revision AS revision,
           upstream_memory_id AS upstream, upstream_revision AS upstreamRevision,
           batch_id AS batch, valid_to AS validTo
         FROM memory_derivations ORDER BY downstream_memory_id, upstream_memory_id`,
      )
      .all();
    expect(arrows).toEqual([
      {
        downstream: "m-insight",
        revision: 2,
        upstream: "m-a",
        upstreamRevision: null,
        batch: "run-1",
        validTo: null,
      },
      {
        downstream: "m-insight",
        revision: 2,
        upstream: "m-b",
        upstreamRevision: null,
        batch: "run-1",
        validTo: null,
      },
      {
        downstream: "m-undone",
        revision: 2,
        upstream: "m-a",
        upstreamRevision: null,
        batch: "run-1",
        validTo: "2026-11-02T00:00:00.000Z",
      },
    ]);
    expect(database.pragma("foreign_key_check(memory_derivations)")).toEqual([]);
  }, 30_000);
});
