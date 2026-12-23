import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApplicationPortError,
  type PayloadRef,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { putPayloadOnce } from "../../apps/agent-service/src/payload-once.ts";

const OWNER_ID = createOwnerId("owner-payload-once");
const AGENT_ID = createAgentId("agent-payload-once");
const NOW = "2026-12-06T00:00:00.000Z";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function store() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-payload-once-"));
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
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
  cleanups.push(() => repository.close());
  const protector = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const protect = (ref: string, text: string) =>
    protector.protect({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      ref,
      contentType: "text/plain",
      dataClassification: "private",
      plaintext: new TextEncoder().encode(text),
      createdAt: NOW,
    });
  return { payloads, protect };
}

describe("payloads written once under a content-addressed ref", () => {
  it("lets three runs that start together store the same memory snapshot, where the second insert used to stop the whole service", async () => {
    const { payloads, protect } = await store();
    const ref = "memory-snapshot:same-digest";
    await expect(
      Promise.all(
        [1, 2, 3].map(() => putPayloadOnce(payloads, ref, () => protect(ref, "同一份记忆快照"))),
      ),
    ).resolves.toHaveLength(3);
    expect((await payloads.get(ref as PayloadRef))?.ref).toBe(ref);
  });

  it("REVERSE: still fails on an error that is not a duplicate", async () => {
    const { payloads, protect } = await store();
    const broken = {
      get: payloads.get.bind(payloads),
      put: async () => {
        throw new ApplicationPortError(PORT_ERROR_CODES.PROVIDER_FAILURE, "disk gone");
      },
    };
    await expect(
      putPayloadOnce(broken, "memory-snapshot:x", () => protect("memory-snapshot:x", "x")),
    ).rejects.toMatchObject({ code: "PORT_PROVIDER_FAILURE" });
  });
});
