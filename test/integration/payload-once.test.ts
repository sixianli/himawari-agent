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
  type SqliteTimedOperation,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { putPayloadOnce } from "../../apps/agent-service/src/payload-once.ts";
import { batchedReads } from "../../packages/persistence-sqlite/src/batched-reads.ts";

const OWNER_ID = createOwnerId("owner-payload-once");
const AGENT_ID = createAgentId("agent-payload-once");
const NOW = "2026-12-06T00:00:00.000Z";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function store(onOperation?: (operation: SqliteTimedOperation) => void) {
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
    ...(onOperation ? { onOperation } : {}),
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

describe("payloads asked for at the same moment", () => {
  const refs = Array.from({ length: 450 }, (_, index) => `payload:together-${index}` as PayloadRef);

  it("come back in a few trips to the database instead of one trip each", async () => {
    const operations: string[] = [];
    const { payloads, protect } = await store(({ operation }) => operations.push(operation));
    for (const ref of refs.slice(0, 3)) await payloads.put(await protect(ref, ref));
    operations.length = 0;
    const found = await Promise.all(refs.map((ref) => payloads.get(ref)));
    expect(found.slice(0, 3).map((payload) => payload?.ref)).toEqual(refs.slice(0, 3));
    expect(found.slice(3).every((payload) => payload === undefined)).toBe(true);
    expect(operations).toEqual(["payload.getMany", "payload.getMany", "payload.getMany"]);
  });

  it("REVERSE: one text asked for alone is still read alone", async () => {
    const operations: string[] = [];
    const { payloads, protect } = await store(({ operation }) => operations.push(operation));
    await payloads.put(await protect("payload:alone", "一条"));
    operations.length = 0;
    expect((await payloads.get("payload:alone" as PayloadRef))?.ref).toBe("payload:alone");
    expect(operations).toEqual(["payload.get"]);
  });
});

describe("batchedReads", () => {
  it("reads each one alone when reading them together fails, so one bad text spoils only itself", async () => {
    const read = batchedReads<string, string>({
      maximum: 10,
      readMany: async () => {
        throw new Error("one of them is broken");
      },
      readOne: async (key) => {
        if (key === "broken") throw new Error("broken");
        return key.toUpperCase();
      },
    });
    const settled = await Promise.allSettled([read("a"), read("broken"), read("b")]);
    expect(
      settled.map((result) => (result.status === "fulfilled" ? result.value : "失败")),
    ).toEqual(["A", "失败", "B"]);
  });
});
