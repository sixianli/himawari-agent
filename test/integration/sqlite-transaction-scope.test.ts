import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ApplicationPortError, type ConversationTurnDocument } from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteDurableOperations } from "../../packages/persistence-sqlite/src/sqlite-durable-operations.ts";
import { SqliteExecutionContext } from "../../packages/persistence-sqlite/src/sqlite-execution-context.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-scope");
const AGENT_ID = createAgentId("agent-scope");
const THREAD_ID = createThreadId("thread-scope");
const T0 = "2026-11-11T00:00:00.000Z";
const roots: string[] = [];
const repositories: SqliteProductStateRepository[] = [];

afterEach(async () => {
  await Promise.all(repositories.splice(0).map((repository) => repository.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const TURN_ORDER = ["a", "b", "c", "after", "inner", "late"];

function turn(id: string, threadId = THREAD_ID): ConversationTurnDocument {
  const sequence = TURN_ORDER.indexOf(id) + 1;
  return {
    id,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threadId,
    day: T0.slice(0, 10),
    firstSequence: sequence,
    lastSequence: sequence,
    messageCount: 0,
    dataClassification: "private",
    startedAt: T0,
    endedAt: T0,
    indexedAt: T0,
    terms: [],
    embedding: null,
  };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function prepare(timeoutMs?: number) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-transaction-scope-"));
  roots.push(stateRoot);
  const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
      VALUES (?, ?, ?, 1, 'open', ?, ?)`,
    )
    .run(THREAD_ID, OWNER_ID, AGENT_ID, T0, T0);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now: () => T0,
    ...(timeoutMs === undefined ? {} : { transactionScopeTimeoutMs: timeoutMs }),
  });
  repositories.push(repository);
  const store = repository.conversationTurns();
  const write = (id: string) => store.upsert(turn(id));
  const has = async (id: string) =>
    (
      await store.listUnembedded({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        model: "none",
        dimensions: 1,
        classifications: ["private"],
        limit: 100,
      })
    ).some((stored) => stored.id === id);
  return { repository, store, has, write, unitOfWork: repository.unitOfWork() };
}

describe.each(["worker", "direct"] as const)(
  "[P3-5] transaction scope on real SQLite through %s",
  (execution) => {
    useSqliteContractExecution(execution);

    it("commits every write of the scope together, lets the scope read its own writes, and hides them from outside readers until commit", async () => {
      const { has, unitOfWork, write } = await prepare();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const seenInside: boolean[] = [];
      const scoped = unitOfWork.run(async () => {
        await write("a");
        seenInside.push(await has("a"));
        await gate;
        await write("b");
      });
      await pause(50);
      expect(await has("a")).toBe(false);
      let outsideWriteDone = false;
      const outsideWrite = write("c").then(() => {
        outsideWriteDone = true;
      });
      await pause(50);
      expect(outsideWriteDone).toBe(false);
      release();
      await scoped;
      await outsideWrite;
      expect(seenInside).toEqual([true]);
      expect(await Promise.all(["a", "b", "c"].map((id) => has(id)))).toEqual([true, true, true]);
    });

    it("tells followers after a write is stored: once for a scope that commits, never for one that rolls back, a read, or the disk upkeep", async () => {
      const { has, repository, unitOfWork, write } = await prepare();
      const changes = repository.storedChanges();
      const heard: number[] = [];
      const seenWhenTold: Promise<boolean>[] = [];
      const leave = changes.subscribe(() => {
        heard.push(changes.version());
        seenWhenTold.push(has("a"));
      });
      await has("a");
      await repository.checkpoint();
      expect(heard).toEqual([]);
      await write("a");
      expect(heard).toEqual([1]);
      await expect(
        unitOfWork.run(async () => {
          await write("b");
          throw new Error("SCOPE_BOOM");
        }),
      ).rejects.toThrow("SCOPE_BOOM");
      expect(heard).toEqual([1]);
      await unitOfWork.run(async () => {
        await write("b");
        await write("c");
      });
      expect(heard).toEqual([1, 2]);
      expect(await Promise.all(seenWhenTold)).toEqual([true, true]);
      leave();
      await write("after");
      expect(heard).toEqual([1, 2]);
      expect(changes.version()).toBe(3);
    });

    it("lets a scope in progress finish and commit before closing the repository", async () => {
      const { repository, unitOfWork, write } = await prepare();
      const scoped = unitOfWork.run(async () => {
        await write("a");
        await pause(150);
        await write("b");
      });
      await pause(50);
      const closing = repository.close();
      await expect(scoped).resolves.toBeUndefined();
      await closing;
    });

    it("rolls every write of the scope back when it throws, and the next write is not affected", async () => {
      const { has, unitOfWork, write } = await prepare();
      await expect(
        unitOfWork.run(async () => {
          await write("a");
          await write("b");
          throw new Error("SCOPE_BOOM");
        }),
      ).rejects.toThrow("SCOPE_BOOM");
      expect(await has("a")).toBe(false);
      expect(await has("b")).toBe(false);
      await write("c");
      expect(await has("c")).toBe(true);
    });

    it("rolls the scope back on a real database failure in the middle of it", async () => {
      const { store, has, unitOfWork, write } = await prepare();
      await expect(
        unitOfWork.run(async () => {
          await write("a");
          await store.upsert(turn("b", createThreadId("thread-that-does-not-exist")));
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      expect(await has("a")).toBe(false);
    });

    it("joins a scope opened inside another scope instead of committing early", async () => {
      const { has, unitOfWork, write } = await prepare();
      await expect(
        unitOfWork.run(async () => {
          await unitOfWork.run(() => write("inner"));
          throw new Error("OUTER_FAILS");
        }),
      ).rejects.toThrow("OUTER_FAILS");
      expect(await has("inner")).toBe(false);
    });

    it("rolls back on timeout, refuses the late writes of the still-running work, and frees the write lane", async () => {
      const { has, unitOfWork, write } = await prepare(300);
      let lateWrite: unknown;
      const started = Date.now();
      await expect(
        unitOfWork.run(async () => {
          await write("a");
          await pause(700);
          lateWrite = await write("late").catch((error: unknown) => error);
        }),
      ).rejects.toMatchObject({ details: { reason: "TRANSACTION_SCOPE_TIMEOUT" } });
      expect(Date.now() - started).toBeLessThan(650);
      await write("after");
      await pause(600);
      expect(lateWrite).toBeInstanceOf(ApplicationPortError);
      expect(lateWrite).toMatchObject({ details: { reason: "TRANSACTION_SCOPE_ENDED" } });
      expect(await Promise.all(["a", "late", "after"].map((id) => has(id)))).toEqual([
        false,
        false,
        true,
      ]);
    });

    it("refuses a write that continues from inside a scope after the scope has ended", async () => {
      const { has, unitOfWork, write } = await prepare();
      let late: Promise<unknown> = Promise.resolve();
      await unitOfWork.run(async () => {
        await write("a");
        late = pause(100).then(() => write("late").catch((error: unknown) => error));
      });
      expect(await late).toMatchObject({ details: { reason: "TRANSACTION_SCOPE_ENDED" } });
      expect(await has("late")).toBe(false);
      expect(await has("a")).toBe(true);
    });
  },
);

describe("[P3-5] transaction scope timeout option", () => {
  it("refuses an invalid timeout before any database worker is started", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-transaction-option-"));
    roots.push(stateRoot);
    const start = vi.spyOn(SqliteExecutionContext, "start");
    await expect(
      SqliteProductStateRepository.open({
        stateRoot,
        minimumFreeBytes: 0,
        now: () => T0,
        transactionScopeTimeoutMs: 0,
      }),
    ).rejects.toBeDefined();
    expect(start).not.toHaveBeenCalled();
    start.mockRestore();
  });
});

describe("[P3-5] transaction scope when the database worker is lost", () => {
  useSqliteContractExecution("worker");

  it("refuses later writes with an error instead of leaving them waiting forever", async () => {
    const { repository, unitOfWork, write } = await prepare();
    const lost = unitOfWork.run(async () => {
      await write("a");
      await (
        repository as unknown as { connections: { context: { close(): Promise<void> } } }
      ).connections.context.close();
    });
    await expect(lost).rejects.toBeDefined();
    const outcome = await Promise.race([
      write("b").then(
        () => "written",
        (error: unknown) => error,
      ),
      pause(1500).then(() => "waiting"),
    ]);
    expect(outcome).toMatchObject({ details: { reason: "TRANSACTION_ROLLBACK_UNCONFIRMED" } });
  });
});

describe("[P3-5] transaction scope when SQLite rolls the transaction back by itself", () => {
  it("refuses every later operation without running it, and refuses to commit", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-transaction-abort-"));
    roots.push(stateRoot);
    const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(THREAD_ID, OWNER_ID, AGENT_ID, T0, T0);
    const operations = new SqliteDurableOperations(
      database,
      (code, message, details) => {
        throw new ApplicationPortError(code as never, message, details);
      },
      () => undefined,
    );
    operations.execute("transaction.begin", {});
    operations.execute("conversationTurn.upsert", { document: turn("a") });
    database.exec("ROLLBACK");
    expect(() =>
      operations.execute("conversationTurn.upsert", { document: turn("b") }),
    ).toThrowError(expect.objectContaining({ details: { reason: "TRANSACTION_ABORTED" } }));
    expect(database.prepare("SELECT count(*) AS n FROM conversation_turns").get()).toEqual({
      n: 0,
    });
    expect(() =>
      operations.execute("conversationTurn.upsert", { document: turn("c") }),
    ).toThrowError(expect.objectContaining({ details: { reason: "TRANSACTION_ABORTED" } }));
    expect(database.prepare("SELECT count(*) AS n FROM conversation_turns").get()).toEqual({
      n: 0,
    });
    operations.execute("transaction.rollback", {});
    operations.execute("transaction.begin", {});
    database.exec("ROLLBACK");
    expect(() => operations.execute("transaction.commit", {})).toThrowError(
      expect.objectContaining({ details: { reason: "TRANSACTION_ABORTED" } }),
    );
    database.close();
  });
});
