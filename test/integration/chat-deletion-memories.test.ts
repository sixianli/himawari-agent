import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  fixedTimeZone,
  type OwnerTimeZoneReader,
  RuntimeHistoryService,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  createAgentId,
  createMemoryId,
  createOwnerId,
  createRunId,
  createThreadId,
} from "@himawari-agent/domain";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatDeletionListFile } from "../../apps/agent-service/src/chat-deletion-list-file.ts";
import { outsideOriginReader } from "../../apps/agent-service/src/memory-outside-origins.ts";
import { ProductionChatDays } from "../../apps/agent-service/src/production-chat-days.ts";
import { ProductionChatDeletion } from "../../apps/agent-service/src/production-chat-deletion.ts";
import { ProductionChatDeletionControl } from "../../apps/agent-service/src/production-chat-deletion-control.ts";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "../../apps/agent-service/src/production-memory-write.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const OWNER_ID = createOwnerId("owner-chat-deletion");
const AGENT_ID = createAgentId("agent-chat-deletion");
const TALK = createThreadId("thread-chat-deletion");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  embedQuery: async () => new Float32Array([1, 0]),
  embedDocument: async () => new Float32Array([1, 0]),
};

let stateRoot: string;
let now: string;
let repository: SqliteProductStateRepository;
let deletion: ProductionChatDeletion;
let deletionOptions: ConstructorParameters<typeof ProductionChatDeletion>[0];
let tools: ProductionMemoryWriteTools;
let memory: DurableMemoryService;
let rounds: number;
let protector: ReturnType<typeof createReferenceAdapterSet>["payloadProtector"];

function sql<T>(work: (connection: ReturnType<typeof openQualifiedDatabase>) => T): T {
  const connection = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    return work(connection);
  } finally {
    connection.close();
  }
}

const payloads = () => repository.payloadStore(OWNER_ID, AGENT_ID);

async function read(ref: string): Promise<string | undefined> {
  const payload = await payloads().get(ref);
  if (!payload) return undefined;
  return new TextDecoder().decode(await protector.unprotect({ ...scope, payload }));
}

async function say(owner: string, agent: string): Promise<string> {
  rounds += 1;
  now = new Date(Date.parse(now) + 60_000).toISOString();
  const run = `run-${rounds}`;
  for (const [role, text] of [
    ["owner", owner],
    ["agent", agent],
  ] as const)
    await payloads().put(
      await protector.protect({
        ...scope,
        ref: `${role}-${rounds}`,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: now,
      }),
    );
  sql((connection) => {
    connection
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
        VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'proof', ?)`,
      )
      .run(`trigger-${run}`, OWNER_ID, AGENT_ID, TALK, run, run, `owner-${rounds}`, now);
    connection
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'session', ?, 1, 'completed', ?, ?)`,
      )
      .run(run, OWNER_ID, AGENT_ID, TALK, `trigger-${run}`, now, now);
    for (const [offset, role] of ["owner", "agent"].entries())
      connection
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence,
            role, content_ref, classification, committed_at, run_id)
          VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'private', ?, ?)`,
        )
        .run(
          `${role}-${rounds}`,
          OWNER_ID,
          AGENT_ID,
          TALK,
          rounds * 2 - 1 + offset,
          role,
          `${role}-${rounds}`,
          now,
          run,
        );
    connection
      .prepare("UPDATE threads SET message_watermark = ? WHERE id = ?")
      .run(rounds * 2, TALK);
  });
  return `owner-${rounds}`;
}

let calls = 0;

async function call(capabilityRef: string, given: Record<string, unknown>): Promise<number> {
  calls += 1;
  const args =
    capabilityRef === MEMORY_FORGET_CAPABILITY_REF
      ? given
      : { ...given, source: given["quote"] === undefined ? "inferred" : "owner_said" };
  const result = (await tools.run({
    runId: createRunId(`run-${rounds}`),
    toolCallId: `call-${calls}`,
    capabilityRef,
    capabilityHandleRef: null,
    arguments: args,
    dataClassification: "private",
    context: { threadId: TALK },
  } as unknown as RuntimeToolInvocation)) as { number: number };
  return result.number;
}

const save = (given: Record<string, unknown>) => call(MEMORY_SAVE_CAPABILITY_REF, given);

async function remembered(): Promise<readonly string[]> {
  const active = await repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
  const texts = await Promise.all(active.map(({ contentRef }) => read(contentRef)));
  return texts.map(String).sort();
}

async function everywhere(word: string): Promise<readonly string[]> {
  const rows = sql(
    (connection) =>
      connection.prepare("SELECT ref FROM payloads ORDER BY ref").pluck().all() as string[],
  );
  const places: string[] = [];
  for (const ref of rows) {
    const state = sql((connection) =>
      connection.prepare("SELECT lifecycle_state FROM payloads WHERE ref = ?").pluck().get(ref),
    );
    if (state !== "active") {
      places.push(`trash:${ref}`);
      continue;
    }
    if ((await read(ref))?.includes(word)) places.push(ref);
  }
  const plain = sql((connection) => {
    const tables = connection
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
      .pluck()
      .all() as string[];
    return tables.filter((table) =>
      JSON.stringify(connection.prepare(`SELECT * FROM "${table}"`).all()).includes(word),
    );
  });
  return [...places, ...plain.map((table) => `table:${table}`)];
}

beforeEach(async () => {
  now = "2026-12-22T00:00:00.000Z";
  rounds = 0;
  stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-memories-"));
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  sql((connection) => {
    connection.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    connection
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    connection
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(TALK, OWNER_ID, AGENT_ID, now, now);
  });
  protector = createReferenceAdapterSet().payloadProtector;
  await open();
});

async function open() {
  const clock = { now: () => now };
  repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now: clock.now,
  });
  memory = new DurableMemoryService({
    state: repository.productMemoryState(),
    jobs: repository.memoryProjectionJobs(),
    provider: new HybridMemoryProvider({
      index: repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.3,
      now: clock.now,
    }),
    content: { readText: async (ref) => (await read(ref)) ?? "" },
    workerId: "chat-deletion-worker",
    now: clock.now,
  });
  const shared = {
    configuration: scope,
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    payloads: payloads(),
    protector,
    clock,
  };
  tools = new ProductionMemoryWriteTools({
    files: {
      import: async () => {
        throw new Error("no file is imported here");
      },
    },
    outsideOrigin: outsideOriginReader(productionToolActionRegistry()),
    writer: new ProductionMemoryWriter({
      timeZone: fixedTimeZone("Asia/Tokyo"),
      ...shared,
      threads: repository.threadRepository(),
      limits: { maximumCharacters: 300, maximumWritesPerRun: 50 },
      ledger: repository.decisionLedger(),
    }),
  });
  deletionOptions = {
    ...shared,
    store: repository.chatDeletions(),
    authority: () => ({ deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 }) as never,
    uploads: { stored: async () => [], forget: async () => undefined },
  };
  deletion = new ProductionChatDeletion(deletionOptions);
}

afterEach(async () => {
  await repository.close();
  await rm(stateRoot, { recursive: true });
});

const remove = (messageId: string, forgetMemories = true) =>
  deletion.delete({
    deletionId: "deletion",
    messageIds: [messageId],
    forgetMemories,
    deleteFiles: true,
  });

const listFile = () => path.join(stateRoot, "data", "chat-deletions.json");

const service = (more: Partial<ConstructorParameters<typeof ProductionChatDeletion>[0]> = {}) =>
  new ProductionChatDeletion({ ...deletionOptions, ...more });

describe("[ADR-0375] the deletion service", () => {
  it("stops a round that is still running before deleting it", async () => {
    const message = await say("帮我查 zyxquartz", "在查");
    sql((connection) =>
      connection.prepare("UPDATE runs SET status = 'running' WHERE id = 'run-1'").run(),
    );
    expect((await deletion.preview([message])).running).toBe(true);
    await expect(remove(message)).rejects.toThrow("CHAT_DELETION_ROUND_RUNNING");
    const stopped: string[][] = [];
    const running = service({
      stops: {
        pause: () => ({ stillWriting: () => false, end: () => undefined }),
        run: async (runId, reasonRef) => {
          stopped.push([runId, reasonRef]);
          sql((connection) =>
            connection.prepare("UPDATE runs SET status = 'cancelled' WHERE id = ?").run(runId),
          );
        },
        tasks: async () => undefined,
      },
    });
    await expect(
      running.delete({
        deletionId: "deletion",
        messageIds: [message],
        forgetMemories: true,
        deleteFiles: true,
      }),
    ).resolves.toMatchObject({ state: "trashed" });
    expect(stopped).toEqual([["run-1", "agent-1"]]);
    await deletion.purge("deletion");
    expect(await everywhere("zyxquartz")).toEqual([]);
  });

  it("throws away the prompt kept for the next model call when rounds go or come back", async () => {
    const kept = repository.cacheKeepalive();
    const message = await say("去 zyxquartz 开会", "好");
    const keep = async (ref: string) =>
      kept.remember({
        ...scope,
        threadId: TALK,
        modelRef: "model",
        provider: "provider",
        model: "model",
        retentionMs: 300_000,
        promptTokens: 10,
        sentAt: now,
        nextAt: now,
        rewriteCostMicros: 1,
        payload: await protector.protect({
          ...scope,
          ref,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode('{"messages":["去 zyxquartz 开会"]}'),
          createdAt: now,
        }),
      });
    await keep("prompt-before");
    expect(await kept.active(scope)).toHaveLength(1);
    await remove(message);
    expect(await kept.active(scope)).toEqual([]);
    expect(await payloads().get("prompt-before")).toBeUndefined();
    await keep("prompt-while-trashed");
    await deletion.restore("deletion");
    expect(await kept.active(scope)).toEqual([]);
    expect(await payloads().get("prompt-while-trashed")).toBeUndefined();
  });

  it("refuses a memory written after the deletion by work that had already read the words", async () => {
    const message = await say("我对 zyxquartz 过敏", "记下了");
    await say("我住在横滨", "记下了");
    await save({ text: "住在横滨", quote: "我住在横滨" });
    const state = repository.productMemoryState();
    const [home] = await state.listActive(OWNER_ID, AGENT_ID);
    if (!home) throw new Error("MEMORY_NOT_SAVED");
    const late = (id: string) =>
      state.save(
        {
          ...home,
          id: createMemoryId(id),
          revision: 1,
          providerRecordId: null,
          sourceRefs: [message],
          sourceTypes: {},
        },
        null,
      );
    await remove(message);
    await expect(late("late-1")).rejects.toMatchObject({ code: "PORT_CONFLICT" });
    await deletion.restore("deletion");
    await expect(late("late-2")).resolves.toMatchObject({ sourceRefs: [message] });
  });

  it("deletes again after an older backup is put back, and purges what was already purged", async () => {
    const list = chatDeletionListFile(listFile());
    const purged = await say("我住在 zyxquartz", "好");
    const trashed = await say("我爱吃 qwvolcano", "好");
    const back = await say("我爱喝 jkmeadow", "好");
    const database = path.join(stateRoot, "product.sqlite");
    sql((connection) => connection.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
    const backup = await readFile(database);
    const before = service({ list });
    await before.sweep();
    const options = { forgetMemories: true, deleteFiles: true };
    await before.delete({ deletionId: "one", messageIds: [purged], ...options });
    await before.purge("one");
    await before.delete({ deletionId: "two", messageIds: [trashed], ...options });
    await before.delete({ deletionId: "three", messageIds: [back], ...options });
    await before.restore("three");
    const times = sql((connection) =>
      connection.prepare("SELECT purge_at FROM chat_deletions WHERE id = 'two'").pluck().get(),
    );
    const saved = await readFile(listFile(), "utf8");
    for (const word of ["zyxquartz", "qwvolcano", "jkmeadow"]) expect(saved).not.toContain(word);

    await repository.close();
    for (const suffix of ["-wal", "-shm"]) await rm(`${database}${suffix}`, { force: true });
    await writeFile(database, backup);
    await open();
    now = new Date(Date.parse(now) + 3_600_000).toISOString();
    expect(await everywhere("zyxquartz")).not.toEqual([]);
    await service({ list: chatDeletionListFile(listFile()) }).redoListed();
    const trashOnly = ["trash:agent-2", "trash:owner-2"];
    expect(await everywhere("zyxquartz")).toEqual(trashOnly);
    expect(await everywhere("qwvolcano")).toEqual(trashOnly);
    expect(await everywhere("jkmeadow")).not.toEqual([]);
    expect(
      sql((connection) =>
        connection
          .prepare("SELECT id, state, purge_at AS purgeAt FROM chat_deletions ORDER BY id")
          .all(),
      ),
    ).toEqual([
      expect.objectContaining({ id: "one", state: "purged" }),
      { id: "two", state: "trashed", purgeAt: times },
    ]);
  });

  it("empties the trash by itself once the seven days are over", async () => {
    const message = await say("我住在 zyxquartz", "好");
    const running = service();
    await remove(message);
    await running.sweep();
    expect(await running.trashed()).toHaveLength(1);
    now = new Date(Date.parse(now) + 7 * 24 * 3_600_000).toISOString();
    await running.sweep();
    expect(await running.trashed()).toEqual([]);
    expect(await everywhere("zyxquartz")).toEqual([]);
  });
});

describe("[ADR-0375] memories go and come back with the round they came from", () => {
  it("shows what will be forgotten, forgets it, and puts it back", async () => {
    await say("我住在横滨", "记下了");
    await save({ text: "住在横滨", quote: "我住在横滨" });
    const about = await say("我体检查出 zyxquartz 偏高", "注意休息");
    const health = await save({ text: "体检 zyxquartz 偏高", quote: "我体检查出 zyxquartz 偏高" });
    expect(await deletion.preview([about])).toMatchObject({
      rounds: 1,
      memories: [{ text: "体检 zyxquartz 偏高" }],
      kept: [],
    });
    await remove(about);
    expect(await remembered()).toEqual(["住在横滨"]);
    expect(
      await repository
        .memoryBook()
        .listInactive({ ...scope, trashedAfter: "2026-12-01T00:00:00.000Z", limit: 10 }),
    ).toEqual([]);
    const emptiedByMemoryTrash = () =>
      repository
        .memoryBook()
        .listExpiredTrash({ ...scope, trashedBefore: "2027-12-01T00:00:00.000Z", limit: 10 });
    expect(await emptiedByMemoryTrash()).toEqual([]);
    await deletion.restore("deletion");
    expect(await remembered()).toEqual(["住在横滨", "体检 zyxquartz 偏高"].sort());
    await call(MEMORY_FORGET_CAPABILITY_REF, { number: health });
    expect(await emptiedByMemoryTrash()).toHaveLength(1);
    expect(await read(about)).toContain("zyxquartz");
  });

  it("leaves the word nowhere once it is purged", async () => {
    await say("我住在横滨", "记下了");
    await save({ text: "住在横滨", quote: "我住在横滨" });
    const about = await say("我体检查出 zyxquartz 偏高", "zyxquartz 要复查");
    await save({
      text: "体检 zyxquartz 偏高",
      quote: "我体检查出 zyxquartz 偏高",
      people: [{ name: "zyxquartz医生" }],
    });
    await remove(about);
    now = "2026-12-28T00:00:00.000Z";
    expect(await deletion.purgeDue()).toBe(0);
    now = "2026-12-30T00:00:00.000Z";
    expect(await deletion.purgeDue()).toBe(1);
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await remembered()).toEqual(["住在横滨"]);
    expect(await deletion.trashed()).toEqual([]);
    await expect(deletion.restore("deletion")).rejects.toThrow("CHAT_DELETION_NOT_IN_TRASH");
  });

  it("goes back to what was known before when only the change came from the deleted round", async () => {
    await say("我住在横滨", "记下了");
    const number = await save({ text: "住在横滨", quote: "我住在横滨" });
    const about = await say("下个月我搬去 zyxquartz 小区", "好的");
    await call(MEMORY_UPDATE_CAPABILITY_REF, {
      number,
      text: "下个月起住 zyxquartz 小区",
      quote: "下个月我搬去 zyxquartz 小区",
    });
    expect(await remembered()).toEqual(["下个月起住 zyxquartz 小区"]);
    await remove(about);
    expect(await remembered()).toEqual(["住在横滨"]);
    await deletion.restore("deletion");
    expect(await remembered()).toEqual(["下个月起住 zyxquartz 小区"]);
  });

  it("clears the replaced wording as well when that change is purged", async () => {
    await say("我住在横滨", "记下了");
    const number = await save({ text: "住在横滨", quote: "我住在横滨" });
    const about = await say("下个月我搬去 zyxquartz 小区", "好的");
    await call(MEMORY_UPDATE_CAPABILITY_REF, {
      number,
      text: "下个月起住 zyxquartz 小区",
      quote: "下个月我搬去 zyxquartz 小区",
    });
    await remove(about);
    await deletion.purge("deletion");
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await remembered()).toEqual(["住在横滨"]);
  });

  it("keeps the memory when the owner turns the switch off, without the quoted words", async () => {
    const about = await say("我体检查出血脂偏高，医生叫 zyxquartz", "注意休息");
    await save({ text: "血脂偏高", quote: "我体检查出血脂偏高，医生叫 zyxquartz" });
    await remove(about, false);
    expect(await remembered()).toEqual(["血脂偏高"]);
    await deletion.purge("deletion");
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await remembered()).toEqual(["血脂偏高"]);
  });

  it("also clears a memory the owner had already thrown away, and does not bring it back", async () => {
    const about = await say("我体检查出 zyxquartz 偏高", "注意休息");
    const number = await save({ text: "zyxquartz 偏高", quote: "我体检查出 zyxquartz 偏高" });
    await call(MEMORY_FORGET_CAPABILITY_REF, { number });
    expect((await deletion.preview([about])).memories).toEqual([]);
    await remove(about);
    await deletion.restore("deletion");
    expect(await remembered()).toEqual([]);
    await deletion.delete({
      deletionId: "again",
      messageIds: [about],
      forgetMemories: true,
      deleteFiles: true,
    });
    await deletion.purge("again");
    expect(await everywhere("zyxquartz")).toEqual([]);
  });

  it("finishes forgetting after being cut off between the two steps", async () => {
    const about = await say("我体检查出 zyxquartz 偏高", "注意休息");
    await save({ text: "zyxquartz 偏高", quote: "我体检查出 zyxquartz 偏高" });
    const trash = memory.trash.bind(memory);
    memory.trash = async () => {
      throw new Error("cut off");
    };
    await expect(remove(about)).rejects.toThrow("cut off");
    expect(await remembered()).toEqual(["zyxquartz 偏高"]);
    memory.trash = trash;
    await deletion.settleMemories();
    expect(await remembered()).toEqual([]);
  });
});

describe("[ADR-0375-D6] what later rounds kept of a deleted one", () => {
  beforeEach(() => {
    sql((connection) => {
      connection
        .prepare(
          `INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch,
            fencing_token)
          VALUES ('deployment', ?, ?, 0, 'active', 1, 1)`,
        )
        .run(OWNER_ID, AGENT_ID);
      connection
        .prepare(
          `INSERT INTO authority_leases (id, owner_id, agent_id, deployment_id, holder_id,
            authority_epoch, fencing_token, acquired_at, expires_at)
          VALUES ('lease', ?, ?, 'deployment', 'holder', 1, 1, ?, '2027-12-22T00:00:00.000Z')`,
        )
        .run(OWNER_ID, AGENT_ID, now);
    });
  });

  const history = () => {
    let next = 0;
    return new RuntimeHistoryService({
      ...scope,
      clock: { now: () => now },
      ids: {
        next: (kind: string) => {
          next += 1;
          return `${kind}-${rounds}-${next}`;
        },
      },
      artifacts: repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, {
        product: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
        lease: { leaseId: "lease", fencingToken: 1 },
      } as never),
      payloads: payloads(),
      protector,
    });
  };

  it("leaves nothing of it in a shortened history, a lookup or a step, and puts it all back", async () => {
    const message = await say("暗号是 zyxquartz，记一下", "记住了：zyxquartz");
    await say("今天天气", "晴");
    const words = [{ role: "compactionSummary", summary: "他说过暗号 zyxquartz。" }];
    const saved = await history().save({
      runId: createRunId("run-2"),
      dataClassification: "private",
      messages: words,
    });
    const copies = {
      "conversation-recall:1": `以前的对话\n【2026-12-22 ${TALK} 1】\n用户：暗号是 zyxquartz，记一下`,
      "conversation-recall:2": `以前的对话\n【2026-12-22 ${TALK} 3】\n用户：今天天气`,
    };
    for (const [ref, text] of Object.entries(copies))
      await payloads().put(
        await protector.protect({
          ...scope,
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: now,
        }),
      );
    await remove(message);
    expect((await everywhere("zyxquartz")).filter((place) => !place.startsWith("trash:"))).toEqual(
      [],
    );
    expect(await read("conversation-recall:2")).toContain("今天天气");
    await deletion.restore("deletion");
    expect(await read("conversation-recall:1")).toContain("zyxquartz");
    expect((await history().load(saved, "private")).messages).toEqual(words);
  });

  it("waits for a history that is being shortened, then takes that too", async () => {
    const message = await say("暗号是 zyxquartz", "好");
    let writing = true;
    let paused = 0;
    const held = service({
      stops: {
        pause: () => {
          paused += 1;
          setTimeout(() => {
            void history()
              .save({
                runId: createRunId("run-1"),
                dataClassification: "private",
                messages: [{ summary: "暗号 zyxquartz" }],
              })
              .then(() => {
                writing = false;
              });
          }, 50);
          return {
            stillWriting: () => writing,
            end: () => {
              paused -= 1;
            },
          };
        },
        run: async () => undefined,
        tasks: async () => undefined,
      },
    });
    await held.delete({
      deletionId: "deletion",
      messageIds: [message],
      forgetMemories: true,
      deleteFiles: true,
    });
    expect(writing).toBe(false);
    expect(paused).toBe(0);
    expect((await everywhere("zyxquartz")).filter((place) => !place.startsWith("trash:"))).toEqual(
      [],
    );
  });
});

describe("[ADR-0375] choosing whole days", () => {
  const sayAt = async (at: string, owner: string) => {
    now = new Date(Date.parse(at) - 60_000).toISOString();
    return say(owner, "好");
  };
  const control = (timeZone: OwnerTimeZoneReader = fixedTimeZone("Asia/Tokyo")) =>
    new ProductionChatDeletionControl({
      configuration: scope,
      deletion,
      days: new ProductionChatDays({
        configuration: scope,
        store: repository.chatDeletions(),
        timeZone,
        clock: { now: () => now },
      }),
      clock: { now: () => now },
    });
  const ask = async (type: string, payload: unknown) =>
    (await control().query({ type, kind: "query", payload } as never)).payload as never;
  const chosen = (dates: readonly string[], until: string, messageIds: readonly string[] = []) => ({
    threadId: null,
    messageIds,
    days: { dates, timeZone: "Asia/Tokyo", until },
  });
  const deleteRounds = (rounds: unknown) =>
    control().execute({
      type: "chat.deletion.delete",
      actor: { actorType: "owner" },
      scope,
      payload: { deletionId: "deletion", rounds, forgetMemories: true, deleteFiles: true },
    } as never);
  const left = () =>
    sql((connection) =>
      connection.prepare("SELECT id FROM thread_messages ORDER BY sequence").pluck().all(),
    );

  it("lists the days as the owner lives them, newest first, and says how many rounds", async () => {
    await sayAt("2026-12-20T14:59:00.000Z", "二十日深夜");
    await sayAt("2026-12-20T15:00:00.000Z", "二十一日零点");
    await sayAt("2026-12-21T03:00:00.000Z", "二十一日中午");
    expect(await ask("chat.deletion.days.read", {})).toEqual({
      days: [
        { date: "2026-12-21", rounds: 2 },
        { date: "2026-12-20", rounds: 1 },
      ],
      timeZone: "Asia/Tokyo",
      generatedAt: now,
    });
    const abroad = await control(fixedTimeZone("America/New_York")).query({
      type: "chat.deletion.days.read",
      kind: "query",
      payload: {},
    } as never);
    expect(abroad.payload).toMatchObject({ days: [{ date: "2026-12-20", rounds: 3 }] });
  });

  it("deletes the chosen day in one go, forgets with it, and puts all of it back", async () => {
    await sayAt("2026-12-20T03:00:00.000Z", "我住在横滨");
    await save({ text: "住在横滨", quote: "我住在横滨" });
    await sayAt("2026-12-21T03:00:00.000Z", "我体检查出 zyxquartz 偏高");
    await save({ text: "体检 zyxquartz 偏高", quote: "我体检查出 zyxquartz 偏高" });
    await sayAt("2026-12-21T04:00:00.000Z", "明天几度");
    const { generatedAt } = await ask("chat.deletion.days.read", {});
    await sayAt("2026-12-21T05:00:00.000Z", "看单子的时候又说了一句");
    const day = chosen(["2026-12-21"], generatedAt);
    expect(await ask("chat.deletion.preview.read", { rounds: day })).toMatchObject({
      rounds: 2,
      memories: [{ text: "体检 zyxquartz 偏高" }],
    });
    const before = left();
    await deleteRounds(day);
    expect(left()).toEqual(["owner-1", "agent-1", "owner-4", "agent-4"]);
    expect(await remembered()).toEqual(["住在横滨"]);
    expect(await ask("chat.deletion.trash.read", {})).toMatchObject({
      deletions: [{ rounds: 2, memories: 1 }],
    });
    await expect(ask("chat.deletion.preview.read", { rounds: day })).rejects.toThrow(
      "CHAT_DELETION_NOT_FOUND",
    );
    await deletion.restore("deletion");
    expect(left()).toEqual(before);
  });

  it("takes what was thought without being said too, so all days leave nothing", async () => {
    await sayAt("2026-12-19T03:00:00.000Z", "zyxquartz");
    await sayAt("2026-12-20T03:00:00.000Z", "想了一下 zyxquartz");
    sql((connection) =>
      connection.prepare("UPDATE thread_messages SET internal = 1 WHERE run_id = 'run-2'").run(),
    );
    await sayAt("2026-12-21T03:00:00.000Z", "zyxquartz 到了");
    const { days, generatedAt } = await ask("chat.deletion.days.read", {});
    const dates = (days as { date: string }[]).map(({ date }) => date);
    expect(dates).toEqual(["2026-12-21", "2026-12-19"]);
    await deleteRounds(chosen(dates, generatedAt));
    await deletion.purge("deletion");
    expect(left()).toEqual([]);
    expect(await everywhere("zyxquartz")).toEqual([]);
  });

  it("adds a later round the owner ticked", async () => {
    await sayAt("2026-12-20T03:00:00.000Z", "礼物订好了");
    const later = await sayAt("2026-12-21T03:00:00.000Z", "礼物到了");
    await sayAt("2026-12-21T04:00:00.000Z", "晚饭吃什么");
    await deleteRounds(chosen(["2026-12-20"], now, [later]));
    expect(left()).toEqual(["owner-3", "agent-3"]);
  });
});

describe("[ADR-0375] the owner's words a skill was written from", () => {
  const quoteOf = (messageId: string, text: string) => ({
    text,
    messageId,
    runId: null,
    saidAt: now,
  });

  async function learn(quotes: readonly ReturnType<typeof quoteOf>[]) {
    now = new Date(Date.parse(now) + 1_000).toISOString();
    const evidence = {
      reason: "周报每周都要写",
      quotes,
      externalOrigins: [],
      before: null,
    };
    for (const [ref, text] of [
      ["skill-content", "先列本周做完的事"],
      ["skill-evidence", JSON.stringify(evidence)],
    ] as const)
      await payloads().put(
        await protector.protect({
          ...scope,
          ref,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: now,
        }),
      );
    sql((connection) => {
      connection
        .prepare(
          `INSERT INTO owner_skills (id, owner_id, agent_id, name, enabled, revision, created_at,
            updated_at) VALUES ('skill', ?, ?, 'weekly-report', 1, 1, ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, now, now);
      connection
        .prepare(
          `INSERT INTO owner_skill_versions (skill_id, version, content_ref, digest, source,
            evidence_ref, run_id, tool_call_id, created_at)
          VALUES ('skill', 1, 'skill-content', ?, 'owner_asked', 'skill-evidence', 'run-learn', 'call', ?)`,
        )
        .run("0".repeat(64), now);
    });
    return evidence;
  }

  const evidenceNow = async () => {
    const ref = sql((connection) =>
      connection.prepare("SELECT evidence_ref FROM owner_skill_versions").pluck().get(),
    ) as string;
    return JSON.parse((await read(ref)) ?? "null");
  };

  const removeAs = (deletionId: string, messageId: string) =>
    deletion.delete({
      deletionId,
      messageIds: [messageId],
      forgetMemories: true,
      deleteFiles: true,
    });

  it("go with the round and come back with it, and the skill stays", async () => {
    const kept = await say("周报用三段写", "好");
    const gone = await say("周报里别提 zyxquartz", "好");
    const evidence = await learn([
      quoteOf(gone, "别提 zyxquartz"),
      quoteOf(kept, "用三段写"),
      quoteOf(gone, "周报里"),
    ]);
    await remove(gone);
    expect(await evidenceNow()).toEqual({ ...evidence, quotes: [evidence.quotes[1]] });
    expect(await read("skill-evidence")).toBeUndefined();
    await deletion.restore("deletion");
    expect(await evidenceNow()).toEqual(evidence);
    await removeAs("again", gone);
    await deletion.purge("again");
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await read("skill-content")).toBe("先列本周做完的事");
  });

  it("come back only for the round that was put back", async () => {
    const first = await say("周报里别提 zyxquartz", "好");
    const second = await say("周报发给 qwvbarium", "好");
    const evidence = await learn([quoteOf(first, "zyxquartz"), quoteOf(second, "qwvbarium")]);
    await removeAs("first", first);
    await removeAs("second", second);
    expect((await evidenceNow()).quotes).toEqual([]);
    await deletion.restore("first");
    expect((await evidenceNow()).quotes).toEqual([evidence.quotes[0]]);
    await deletion.restore("second");
    expect((await evidenceNow()).quotes).toHaveLength(2);
    expect((await evidenceNow()).quotes).toEqual(expect.arrayContaining([...evidence.quotes]));
  });

  it("do not stop the round from coming back when the skill was deleted meanwhile", async () => {
    const message = await say("周报里别提 zyxquartz", "好");
    await learn([quoteOf(message, "zyxquartz")]);
    await remove(message);
    sql((connection) => connection.prepare("DELETE FROM owner_skills").run());
    await expect(deletion.restore("deletion")).resolves.toMatchObject({ state: "restored" });
  });
});

describe("[ADR-0375] the owner's words the way of talking was written from", () => {
  const CONTENT = "回答先说结论。";

  async function put(ref: string, text: string) {
    await payloads().put(
      await protector.protect({
        ...scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: now,
      }),
    );
  }

  async function soulVersion(quotes: readonly Record<string, unknown>[]) {
    now = new Date(Date.parse(now) + 1_000).toISOString();
    await put("soul-content", CONTENT);
    await put("soul-evidence", JSON.stringify({ quotes }));
    sql((connection) =>
      connection
        .prepare(
          `INSERT INTO soul_versions (owner_id, agent_id, version, content_ref, digest, source,
            evidence_ref, request_key, created_at)
          VALUES (?, ?, 1, 'soul-content', ?, 'chat', 'soul-evidence', 'first', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, "0".repeat(64), now),
    );
  }

  async function proposal(id: string, runId: string, quotes: readonly Record<string, unknown>[]) {
    now = new Date(Date.parse(now) + 1_000).toISOString();
    await put(`proposal-${id}`, JSON.stringify({ text: CONTENT, quotes, rules: [] }));
    sql((connection) =>
      connection
        .prepare(
          `INSERT INTO soul_proposals (id, owner_id, agent_id, kind, subject_digest, content_ref,
            state, run_id, tool_call_id, expires_at, created_at)
          VALUES (?, ?, ?, 'noticed', ?, ?, 'waiting', ?, 'call', ?, ?)`,
        )
        .run(
          id,
          OWNER_ID,
          AGENT_ID,
          "0".repeat(64),
          `proposal-${id}`,
          runId,
          "2027-01-31T00:00:00.000Z",
          now,
        ),
    );
  }

  const heldBy = async (column: string, table: string) => {
    const ref = sql((connection) =>
      connection.prepare(`SELECT ${column} FROM ${table}`).pluck().get(),
    ) as string;
    return JSON.parse((await read(ref)) ?? "null");
  };
  const states = () =>
    sql((connection) =>
      connection.prepare("SELECT id, state FROM soul_proposals ORDER BY id").raw().all(),
    );

  it("go with the round by the time they were said, and what was written stays", async () => {
    const kept = await say("以后先说结论", "好");
    const keptAt = now;
    const gone = await say("以后别提 zyxquartz", "好");
    const quotes = [
      { text: "先说结论", saidAt: keptAt },
      { text: "别提 zyxquartz", saidAt: now },
    ];
    await soulVersion(quotes);
    await remove(gone);
    expect((await heldBy("evidence_ref", "soul_versions")).quotes).toEqual([quotes[0]]);
    expect(await read("soul-content")).toBe(CONTENT);
    await deletion.restore("deletion");
    expect((await heldBy("evidence_ref", "soul_versions")).quotes).toEqual(quotes);
    await deletion.delete({
      deletionId: "again",
      messageIds: [gone],
      forgetMemories: true,
      deleteFiles: true,
    });
    await deletion.purge("again");
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await read(kept)).toBe("以后先说结论");
  });

  it("leave a suggestion another round made, which still waits for its answer", async () => {
    const gone = await say("以后别提 zyxquartz", "好");
    const saidAt = now;
    await say("今天天气怎么样", "晴");
    const quotes = [{ messageId: gone, text: "别提 zyxquartz", saidAt }];
    await proposal("p1", "run-2", quotes);
    await remove(gone);
    expect(await heldBy("content_ref", "soul_proposals")).toMatchObject({
      text: CONTENT,
      quotes: [],
    });
    expect(states()).toEqual([["p1", "waiting"]]);
    await deletion.restore("deletion");
    expect((await heldBy("content_ref", "soul_proposals")).quotes).toEqual(quotes);
  });

  it("bring a suggestion back as withdrawn when a newer one is waiting", async () => {
    const gone = await say("以后别提 zyxquartz", "好");
    await proposal("p1", "run-1", []);
    await remove(gone);
    expect(states()).toEqual([]);
    await say("以后短一点", "好");
    await proposal("p2", "run-2", []);
    await deletion.restore("deletion");
    expect(states()).toEqual([
      ["p1", "withdrawn"],
      ["p2", "waiting"],
    ]);
  });

  it("are the only part of a written version that can change", async () => {
    await soulVersion([]);
    expect(() =>
      sql((connection) => connection.prepare("UPDATE soul_versions SET source = 'factory'").run()),
    ).toThrow("SOUL_VERSION_IMMUTABLE");
  });
});
