import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { createThreadId } from "@himawari-agent/domain";
import {
  buildPortableExport,
  importPortableExport,
  SqliteGovernedDeletionAdapter,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { dropRetiredTables, RETIRED_TABLES } from "../fixtures/sqlite-migrated-template.ts";
import { openSide, putPayload, type Side, seedEverything } from "./data-export-fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const NOW = "2026-12-23T00:00:00.000Z";
const LATER = "2027-01-23T00:00:00.000Z";
const PASSPHRASE = "测试口令-correct horse battery staple";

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
    dropRetiredTables(side.database);
    return side;
  }

  it("covers the chat search index and the four tables nothing uses any more", () => {
    expect([...RETIRED_TABLES].sort()).toEqual([
      "memory_conversation_review_changes",
      "memory_conversation_reviews",
      "run_checkpoints",
      "storage_health_samples",
      "thread_search_projection",
      "thread_title_search_projection",
    ]);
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

  it("moves a chat to the trash when the owner deletes it", async () => {
    const side = await sideWithoutRetiredTables("retired-trash");
    const scope = { ownerId: side.ownerId, agentId: side.agentId };
    const threadId = createThreadId("thread-trash");
    side.database
      .prepare(
        `INSERT INTO deployments
          (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES ('deployment-trash', ?, ?, 0, 'active', 1, 1)`,
      )
      .run(side.ownerId, side.agentId);
    side.database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 0, 'open', ?, ?)`,
      )
      .run(threadId, side.ownerId, side.agentId, NOW, NOW);
    await putPayload(side, "trash-result", "{}");
    side.database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot: side.directory,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    const deleted = await repository
      .threadRepository()
      .requestDeletion({
        ...scope,
        threadId,
        expectedThreadRevision: 0,
        mode: "trash",
        reasonCode: "OWNER_REQUESTED",
        authorizationRef: null,
        recentAuthenticationRef: null,
        idempotencyKey: "trash-once" as never,
        semanticFingerprint: "trash-once",
        resultRef: "trash-result" as never,
        requestedAt: NOW,
        authority: {
          deploymentId: "deployment-trash",
          authorityEpoch: 1,
          fencingToken: 1,
        } as never,
      })
      .finally(() => repository.close());
    expect(deleted.thread.status).toBe("trashed");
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
    await putPayload(side, "asked", "今天天气怎么样");
    side.database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
        VALUES ('trigger-retired', ?, ?, 'thread-retired', 'asked', 'user_message', 'asked',
          'asked', 'proof', ?)`,
      )
      .run(side.ownerId, side.agentId, NOW);
    side.database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES ('run-retired', ?, ?, 'thread-retired', 'session', 'trigger-retired', 1,
          'completed', ?, ?)`,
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
