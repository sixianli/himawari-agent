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

const MIGRATION = "20261217030503";
const T0 = "2026-12-10T09:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function upgrade(withMainThread: readonly string[], owners: readonly string[]) {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-review-migration-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const target = migrations.find(({ id }) => id === MIGRATION);
  if (!target) throw new Error("MIGRATION_MISSING");
  applyMigrations(
    database,
    migrations.filter((migration) => migration.sequence < target.sequence),
  );
  database.pragma("foreign_keys = OFF");
  for (const owner of owners) {
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(`agent-${owner}`, owner);
  }
  for (const owner of withMainThread)
    database
      .prepare(
        "INSERT INTO main_threads (owner_id, agent_id, thread_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(owner, `agent-${owner}`, `thread-${owner}`, T0);
  database.pragma("foreign_keys = ON");
  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "pre-migration.sqlite"),
  );
  applyMigrations(database, migrations, { snapshot });
  return database;
}

describe("the upgrade that adds main-thread reviews", () => {
  it("[ADR-0341] sets one first review, due now and marked as set by the upgrade, for each existing main conversation", async () => {
    const database = await upgrade(["owner-a", "owner-b"], ["owner-a", "owner-b"]);
    try {
      const rows = database
        .prepare(
          `SELECT owner_id AS owner, agent_id AS agent, set_by AS setBy, status,
             basis_ref AS basisRef, about_ref AS aboutRef, id, due_at AS dueAt
           FROM main_thread_reviews ORDER BY owner_id`,
        )
        .all() as { id: string; dueAt: string }[];
      expect(rows).toEqual([
        expect.objectContaining({
          owner: "owner-a",
          agent: "agent-owner-a",
          setBy: "launch",
          status: "active",
          basisRef: null,
          aboutRef: null,
        }),
        expect.objectContaining({ owner: "owner-b", agent: "agent-owner-b", setBy: "launch" }),
      ]);
      for (const row of rows) {
        expect(row.id).toMatch(/^review:launch:[0-9a-f]{32}$/u);
        expect(Date.parse(row.dueAt)).toBeGreaterThan(Date.parse(T0));
      }
    } finally {
      database.close();
    }
  }, 30_000);

  it("[ADR-0341] REVERSE: a new install with no main conversation gets no review, and a review she sets needs a reason", async () => {
    const database = await upgrade([], ["owner-new"]);
    try {
      expect(database.prepare("SELECT 1 FROM main_thread_reviews").all()).toEqual([]);
      expect(() =>
        database
          .prepare(
            `INSERT INTO main_thread_reviews (id, owner_id, agent_id, due_at, about_ref, basis_ref,
               set_by, status, created_by_run_id, fired_at, created_at, updated_at)
             VALUES ('review:x', 'owner-new', 'agent-owner-new', ?, NULL, NULL, 'himawari',
               'active', NULL, NULL, ?, ?)`,
          )
          .run(T0, T0, T0),
      ).toThrow(/CHECK constraint failed/u);
    } finally {
      database.close();
    }
  }, 30_000);
});
