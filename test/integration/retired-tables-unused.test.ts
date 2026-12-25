import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  buildPortableExport,
  importPortableExport,
  SqliteGovernedDeletionAdapter,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { schemaCatalog } from "../../packages/persistence-sqlite/src/schema-catalog.ts";
import { openSide, type Side, seedEverything } from "./data-export-fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const NOW = "2026-12-23T00:00:00.000Z";
const LATER = "2027-01-23T00:00:00.000Z";
const PASSPHRASE = "测试口令-correct horse battery staple";
const RETIRED = schemaCatalog
  .filter(({ lifecycle }) => /a later migration (?:drops|does) it$/u.test(lifecycle))
  .map(({ table }) => table);

describe("[ADR-0351] this version keeps working after the next one drops the retired tables", () => {
  useSqliteContractExecution("direct");
  const sides: Side[] = [];
  afterEach(async () => {
    for (const side of sides.splice(0)) {
      if (side.database.open) side.database.close();
      await rm(side.directory, { recursive: true, force: true });
    }
  });

  async function sideWithoutRetiredTables(suffix: string, seed = false): Promise<Side> {
    const side = await openSide(suffix);
    sides.push(side);
    if (seed) await seedEverything(side);
    const { database } = side;
    database.pragma("foreign_keys = OFF");
    database.pragma("legacy_alter_table = ON");
    database.exec(`
      CREATE TABLE memory_generations_rebuilt (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        model_descriptor_ref TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        output_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT
      ) STRICT;
      INSERT INTO memory_generations_rebuilt
        SELECT id, owner_id, agent_id, thread_id, status, model_descriptor_ref, policy_version,
          output_ref FROM memory_generations;
      DROP TABLE memory_generations;
      ALTER TABLE memory_generations_rebuilt RENAME TO memory_generations;
    `);
    for (const table of RETIRED) database.exec(`DROP TABLE ${table}`);
    database.pragma("legacy_alter_table = OFF");
    database.pragma("foreign_keys = ON");
    return side;
  }

  it("drops the tables Andy approved, so the checks below really run without them", () => {
    expect(RETIRED).toEqual(
      expect.arrayContaining([
        "attention_decisions",
        "decision_prereviews",
        "decision_signals",
        "ledger_observation_checks",
        "ledger_observation_start",
        "memory_capture_backlog",
        "owner_identity_bindings",
        "thread_checkpoint_jobs",
        "thread_checkpoint_sources",
      ]),
    );
  });

  it("exports everything and imports it into another copy", async () => {
    const source = await sideWithoutRetiredTables("retired-source", true);
    const { files, manifest } = await buildPortableExport({
      database: source.database,
      scope: { ownerId: source.ownerId, agentId: source.agentId },
      migrationSequence: source.migrationSequence,
      protector: source.protector,
      policy: createDataExportTextPolicy(),
      now: () => NOW,
      sealPassphrase: PASSPHRASE,
      withEvidence: true,
    });
    const target = await sideWithoutRetiredTables("retired-target");
    const report = await importPortableExport(files, {
      database: target.database,
      scope: { ownerId: target.ownerId, agentId: target.agentId },
      migrationSequence: target.migrationSequence,
      protector: target.protector,
      now: () => NOW,
      passphrase: PASSPHRASE,
    });
    expect(manifest.counts.memories).toBeGreaterThan(0);
    expect(report.imported.memories).toBeGreaterThan(0);
  });

  it("starts, writes a memory generation and purges a trashed thread", async () => {
    const side = await sideWithoutRetiredTables("retired-running");
    const scope = { ownerId: side.ownerId, agentId: side.agentId };
    side.database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES ('thread-retired', ?, ?, 0, 'open', ?, ?)`,
      )
      .run(side.ownerId, side.agentId, NOW, NOW);
    side.database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot: side.directory,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    const generation = await repository.memoryBook().directGeneration(scope);
    expect(await repository.memoryBook().latestGeneration(scope)).toBe(generation);
    await repository.close();

    const databasePath = path.join(side.directory, "data", "product.sqlite");
    for (const name of ["data", "cache"])
      await mkdir(path.join(side.directory, name), { recursive: true, mode: 0o700 });
    await rename(path.join(side.directory, "product.sqlite"), databasePath);
    const deletion = new SqliteGovernedDeletionAdapter({
      stateRoot: side.directory,
      databasePath,
      ...scope,
      now: () => NOW,
    });
    await deletion.trashThread("thread-retired");
    const [purged] = await deletion.purgeExpiredTrash(LATER);
    expect(purged).toMatchObject({ objectId: "thread-retired" });
  });
});
