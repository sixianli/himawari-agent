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
const T0 = "2026-12-22T00:00:00.000Z";
const OWNER = "owner-origins-migration";
const AGENT = "agent-origins-migration";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0378] memory origins migration", () => {
  it("lists the origins in the schema catalog as rows that are never deleted", () => {
    expect(schemaCatalog.find(({ table }) => table === "memory_origins")).toMatchObject({
      productPort: "ProductMemoryStatePort",
    });
  });

  it("gives every memory stored before it an origin, and leaves what waited for confirmation unchecked", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-origins-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === "memory_origins");
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    database.pragma("foreign_keys = OFF");
    const record = database.prepare(
      `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at, tentative,
        import_batch_id)
       VALUES (?, ?, ?, 1, 'active', 'payload-x', 'private', ?, 800, 'p', ?, ?, ?)`,
    );
    record.run("m-said", OWNER, AGENT, 0, T0, 0, null);
    record.run("m-waiting", OWNER, AGENT, 0, T0, 1, null);
    record.run("m-guessed", OWNER, AGENT, 1, T0, 0, null);
    record.run("m-imported", OWNER, AGENT, 0, T0, 0, "import-1");
    record.run("memory:mcp:1", OWNER, AGENT, 0, T0, 0, null);
    record.run("memory:reminder:1", OWNER, AGENT, 0, T0, 0, null);
    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, index + 1), { snapshot });
    expect(database.prepare("SELECT id, origin FROM memory_records ORDER BY id").all()).toEqual([
      { id: "m-guessed", origin: "inferred" },
      { id: "m-imported", origin: "import" },
      { id: "m-said", origin: "owner" },
      { id: "m-waiting", origin: "unchecked" },
      { id: "memory:mcp:1", origin: "agent" },
      { id: "memory:reminder:1", origin: "reminder" },
    ]);
    database.close();
  }, 30_000);
});
