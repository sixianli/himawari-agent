import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  type SqliteBackgroundCheckpoint,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";

const OWNER_ID = createOwnerId("owner-background-checkpoint");
const AGENT_ID = createAgentId("agent-background-checkpoint");
const NOW = "2026-12-07T00:00:00.000Z";
const PAGE_BYTES = 4096;
const AUTO_CHECKPOINT_PAGES = 1000;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function openRepository(checkpointIntervalMs: number) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-background-checkpoint-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  await mkdir(path.join(stateRoot, "data"));
  const file = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database.close();
  const checkpoints: SqliteBackgroundCheckpoint[] = [];
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now: () => NOW,
    checkpointIntervalMs,
    onCheckpoint: (checkpoint) => checkpoints.push(checkpoint),
  });
  cleanups.push(() => repository.close());
  return { repository, walFile: `${file}-wal`, checkpoints };
}

async function writeManyPages(repository: SqliteProductStateRepository) {
  const protector = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const text = "向日葵".repeat(20_000);
  for (let index = 0; index < 160; index += 1) {
    const ref = `background-checkpoint:${index}`;
    await payloads.put(
      await protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(`${index}${text}`),
        createdAt: NOW,
      }),
    );
  }
}

describe("WAL checkpoints run on their own connection, not inside whichever commit fills the log", () => {
  it("leaves the WAL growing past the old auto-checkpoint size when no background pass has run, so no write commit pays for a checkpoint", async () => {
    const { repository, walFile } = await openRepository(600_000);
    await writeManyPages(repository);
    const walPages = (await stat(walFile)).size / PAGE_BYTES;
    expect(walPages).toBeGreaterThan(AUTO_CHECKPOINT_PAGES * 1.5);
  });

  it("copies the WAL back with a timed PASSIVE pass on the checkpoint connection", async () => {
    const { repository, checkpoints } = await openRepository(10);
    await writeManyPages(repository);
    await expect
      .poll(() => checkpoints.some((checkpoint) => checkpoint.checkpointed > 0), {
        timeout: 10_000,
      })
      .toBe(true);
    const copied = checkpoints.find((checkpoint) => checkpoint.checkpointed > 0);
    expect(copied?.runMs).toEqual(expect.any(Number));
    expect(copied?.busy).toBe(0);
  });
});
