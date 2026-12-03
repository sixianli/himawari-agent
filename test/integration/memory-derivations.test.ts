import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  type MemoryContentPort,
  type MemoryProviderProjectionPort,
  type ProductMemoryRecord,
} from "@himawari-agent/application";
import {
  createAgentId,
  createMemoryGenerationId,
  createMemoryId,
  createOwnerId,
  createThreadId,
} from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-derivation");
const OTHER_OWNER_ID = createOwnerId("owner-derivation-other");
const AGENT_ID = createAgentId("agent-derivation");
const OTHER_AGENT_ID = createAgentId("agent-derivation-other");
const THREAD_ID = createThreadId("thread-derivation");
const GENERATION_ID = createMemoryGenerationId("generation-derivation");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-12-03T00:00:00.000Z";

class FixtureContent implements MemoryContentPort {
  async readText(): Promise<string> {
    return "fixture";
  }
}
class NoopProvider implements MemoryProviderProjectionPort {
  async upsert(input: { readonly memory: ProductMemoryRecord }) {
    return input.memory.providerRecordId ?? `provider-${input.memory.id}`;
  }
  async delete() {}
  async search() {
    return [];
  }
  async clearScope() {}
}

describe.each(["worker", "direct"] as const)("memory derivations through %s", (execution) => {
  useSqliteContractExecution(execution);
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-derivations-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    for (const [owner, agent] of [
      [OWNER_ID, AGENT_ID],
      [OTHER_OWNER_ID, OTHER_AGENT_ID],
    ] as const) {
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(agent, owner);
    }
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(THREAD_ID, OWNER_ID, AGENT_ID, T0, T0);
    const insertPayload = database.prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
        encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
      ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
        'active', ?, 'text/plain')`,
    );
    for (const ref of ["payload-1", "payload-2", "payload-3"])
      insertPayload.run(ref, OWNER_ID, AGENT_ID, `sha256:${ref}`, T0);
    insertPayload.run("payload-other", OTHER_OWNER_ID, OTHER_AGENT_ID, "sha256:other", T0);
    database
      .prepare(
        `INSERT INTO thread_checkpoint_jobs (
          id, generation_id, owner_id, agent_id, thread_id, revision, source_watermark,
          policy_version, status, attempt_count, requested_at
        ) VALUES ('checkpoint-derivation', ?, ?, ?, ?, 1, 1, 'memory-policy-v1', 'completed', 1, ?)`,
      )
      .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID, T0);
    database
      .prepare(
        `INSERT INTO memory_generations (
          id, checkpoint_job_id, owner_id, agent_id, thread_id, status,
          model_descriptor_ref, policy_version, output_ref
        ) VALUES (?, 'checkpoint-derivation', ?, ?, ?, 'completed', 'model-fixture', 'memory-policy-v1', NULL)`,
      )
      .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    const memory = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider: new NoopProvider(),
      content: new FixtureContent(),
      workerId: "derivation-worker",
      now: () => T0,
      maximumProjectionAttempts: 3,
      projectionLeaseMs: 10_000,
    });
    return { repository, memory, state: repository.productMemoryState() };
  }

  function create(id: string, contentRef = "payload-1") {
    return {
      decision: "create",
      memory: {
        id: createMemoryId(id),
        ...scope,
        contentRef,
        dataClassification: "private",
        sourceThreadId: THREAD_ID,
        sourceRefs: [`message-${id}`],
        inference: false,
        confidencePermille: 1000,
        policyVersion: "memory-policy-v1",
      },
    } as const;
  }

  const basis = (...ids: string[]) =>
    ids.map((id) => ({ memoryId: createMemoryId(id), revision: 1 }));
  const query = (id: string, maxDepth = 8, maxNodes = 100) => ({
    ...scope,
    memoryId: createMemoryId(id),
    maxDepth,
    maxNodes,
  });

  async function chain(memory: DurableMemoryService) {
    await memory.applyProposal(create("m-city"), GENERATION_ID);
    await memory.applyProposal(create("m-weekend"), GENERATION_ID, undefined, undefined, {
      batchId: "batch-1",
      basis: basis("m-city"),
    });
    await memory.applyProposal(create("m-habit"), GENERATION_ID, undefined, undefined, {
      batchId: "batch-2",
      basis: basis("m-city", "m-weekend"),
    });
    await memory.applyProposal(create("m-latte"), GENERATION_ID);
  }

  it("follows the arrows down in upstream-first order and up again, and ignores unrelated memories", async () => {
    const { repository, memory, state } = await fixture();
    try {
      await chain(memory);
      const down = await state.downstreamOf(query("m-city"));
      expect(down.truncated).toBe(false);
      expect(down.nodes.map(({ memoryId, depth }) => [memoryId, depth])).toEqual([
        ["m-weekend", 1],
        ["m-habit", 2],
      ]);
      const up = await state.upstreamOf(query("m-habit"));
      expect(up.nodes.map(({ memoryId }) => memoryId).sort()).toEqual(["m-city", "m-weekend"]);
      expect((await state.downstreamOf(query("m-latte"))).nodes).toEqual([]);
      expect((await state.downstreamOf(query("m-habit"))).nodes).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("reports truncation when the depth or the node limit cuts the walk", async () => {
    const { repository, memory, state } = await fixture();
    try {
      await chain(memory);
      const shallow = await state.downstreamOf(query("m-city", 1));
      expect(shallow.truncated).toBe(true);
      expect(shallow.nodes.every(({ depth }) => depth === 1)).toBe(true);
      expect((await state.downstreamOf(query("m-city", 2))).truncated).toBe(false);
      expect(await state.downstreamOf(query("m-city", 8, 1))).toMatchObject({ truncated: true });
    } finally {
      await repository.close();
    }
  });

  it("refuses a basis that makes a cycle, names itself, is empty, is missing, or belongs to someone else", async () => {
    const { repository, memory, state } = await fixture();
    try {
      await chain(memory);
      const current = await state.read(createMemoryId("m-city"));
      if (!current) throw new Error("m-city missing");
      const revise = (derivation: { batchId: string; basis: ReturnType<typeof basis> }) =>
        memory.applyProposal(
          {
            decision: "update",
            memoryId: current.id,
            contentRef: "payload-2",
            sourceRefs: ["message-update"],
            dataClassification: "private",
            inference: false,
            confidencePermille: 1000,
            policyVersion: "memory-policy-v1",
          } as never,
          GENERATION_ID,
          undefined,
          undefined,
          derivation,
        );
      await expect(revise({ batchId: "bad-1", basis: basis("m-habit") })).rejects.toThrow();
      await expect(revise({ batchId: "bad-2", basis: basis("m-city") })).rejects.toThrow();
      await expect(revise({ batchId: "bad-3", basis: [] })).rejects.toThrow();
      await expect(revise({ batchId: "bad-4", basis: basis("m-nowhere") })).rejects.toThrow();
      await expect(
        memory.applyProposal(
          {
            ...create("m-foreign", "payload-other"),
            memory: {
              ...create("m-foreign").memory,
              ownerId: OTHER_OWNER_ID,
              agentId: OTHER_AGENT_ID,
              contentRef: "payload-other",
              sourceThreadId: null,
            },
          },
          GENERATION_ID,
          undefined,
          undefined,
          { batchId: "bad-5", basis: basis("m-city") },
        ),
      ).rejects.toThrow();
      expect((await state.read(createMemoryId("m-city")))?.revision).toBe(1);
      expect(await state.read(createMemoryId("m-foreign"))).toBeUndefined();
      expect((await state.downstreamOf(query("m-city"))).nodes).toHaveLength(2);
    } finally {
      await repository.close();
    }
  });

  it("a new revision replaces the old arrows, and the replaced arrows no longer count", async () => {
    const { repository, memory, state } = await fixture();
    try {
      await chain(memory);
      const habit = await state.read(createMemoryId("m-habit"));
      if (!habit) throw new Error("m-habit missing");
      await memory.applyProposal(
        {
          decision: "update",
          memoryId: habit.id,
          contentRef: "payload-3",
          sourceRefs: ["message-habit-2"],
          dataClassification: "private",
          inference: false,
          confidencePermille: 1000,
          policyVersion: "memory-policy-v1",
        } as never,
        GENERATION_ID,
        undefined,
        undefined,
        { batchId: "batch-3", basis: basis("m-latte") },
      );
      expect(
        (await state.downstreamOf(query("m-city"))).nodes.map(({ memoryId }) => memoryId),
      ).toEqual(["m-weekend"]);
      expect(
        (await state.downstreamOf(query("m-latte"))).nodes.map(({ memoryId }) => memoryId),
      ).toEqual(["m-habit"]);
    } finally {
      await repository.close();
    }
  });

  it("a write without a derivation records no arrows", async () => {
    const { repository, memory, state } = await fixture();
    try {
      await memory.applyProposal(create("m-a"), GENERATION_ID);
      await memory.applyProposal(create("m-b"), GENERATION_ID);
      expect((await state.downstreamOf(query("m-a"))).nodes).toEqual([]);
    } finally {
      await repository.close();
    }
  });
});
