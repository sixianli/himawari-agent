import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const ipc = vi.hoisted(() => ({
  configuration: {
    databasePath: "",
    writerSequence: 0,
    busyTimeoutMs: 1,
    minimumFreeBytes: 0,
    warningFreeBytes: 0,
  },
  on: vi.fn(),
  receive: vi.fn<() => { readonly message: unknown } | undefined>(),
  postMessage: vi.fn(),
  close: vi.fn(),
}));
vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: ipc.configuration,
  parentPort: { on: ipc.on, postMessage: ipc.postMessage, close: ipc.close },
  receiveMessageOnPort: ipc.receive,
}));
let directory: string;
let listener: ((request: { id: number; operation: string; payload: unknown }) => void) | undefined;
let sequence = 0;
function request(operation: string, payload: unknown = {}) {
  if (!listener) throw new Error("Worker message listener is unavailable");
  const id = ++sequence;
  listener({ id, operation, payload });
  const response = ipc.postMessage.mock.calls.at(-1)?.[0];
  expect(response?.id).toBe(id);
  return response;
}
beforeEach(async () => {
  listener = undefined;
  vi.resetModules();
  vi.clearAllMocks();
  directory = await mkdtemp(path.join(tmpdir(), "himawari-worker-contract-"));
  ipc.configuration.databasePath = path.join(directory, "state.sqlite");
  const database = await openMigratedDatabase(ipc.configuration.databasePath);
  ipc.configuration.writerSequence = Number(
    database
      .prepare("SELECT value FROM schema_metadata WHERE key='current_sequence'")
      .pluck()
      .get(),
  );
  database.prepare("INSERT INTO owners(id,revision) VALUES ('owner',0)").run();
  database.prepare("INSERT INTO agents(id,owner_id,revision) VALUES ('agent','owner',0)").run();
  database
    .prepare(
      "INSERT INTO deployments(id,owner_id,agent_id,revision,status,authority_epoch,fencing_token) VALUES ('deployment','owner','agent',0,'active',1,1)",
    )
    .run();
  database.close();
  await import("../src/sqlite-worker.ts");
  listener = ipc.on.mock.calls.find(([event]) => event === "message")?.[1];
  expect(listener).toBeTypeOf("function");
});
afterEach(async () => {
  if (listener) request("close");
  await rm(directory, { recursive: true, force: true });
});
function requestTogether(...requests: readonly (readonly [operation: string, payload: unknown])[]) {
  if (!listener) throw new Error("Worker message listener is unavailable");
  const [first, ...queued] = requests.map(([operation, payload]) => ({
    id: ++sequence,
    operation,
    payload,
  }));
  if (!first) throw new Error("Expected a request");
  ipc.receive.mockImplementation(() => {
    const message = queued.shift();
    return message ? { message } : undefined;
  });
  ipc.postMessage.mockClear();
  listener(first);
  ipc.receive.mockReset();
  return ipc.postMessage.mock.calls.map(([answer]) => answer);
}
async function commitsInLog() {
  const log = await readFile(`${ipc.configuration.databasePath}-wal`);
  if (log.length === 0) return 0;
  const frameBytes = 24 + log.readUInt32BE(8);
  const salt = log.subarray(16, 24);
  let commits = 0;
  for (let at = 32; at + frameBytes <= log.length; at += frameBytes)
    if (log.subarray(at + 8, at + 16).equals(salt) && log.readUInt32BE(at + 4) !== 0) commits += 1;
  return commits;
}
const ORDER = ["first", "second", "third", "refused"] as const;
const add = (id: (typeof ORDER)[number], revision = 0) =>
  [
    "deployment.save",
    {
      deployment: {
        id,
        ownerId: "owner",
        agentId: "agent",
        revision,
        status: "inactive_ready",
        authorityEpoch: 2 + ORDER.indexOf(id),
        fencingToken: 0,
        transferId: null,
      },
      expectedRevision: 0,
    },
  ] as const;
const ADDED = "SELECT id FROM deployments WHERE status = 'inactive_ready' ORDER BY id";

const AUTHORITY_TABLES = [
  "grants",
  "approval_requests",
  "authorization_reservations",
  "authorization_usage",
  "product_state_records",
];

describe("[NL-4] authority revision counter", () => {
  it("[NL-4] keeps an insert, update and delete trigger on every authority table after all migrations", () => {
    const database = new Database(ipc.configuration.databasePath, { readonly: true });
    try {
      const triggers = database
        .prepare("SELECT tbl_name, name FROM sqlite_master WHERE type = 'trigger'")
        .all() as { tbl_name: string; name: string }[];
      for (const table of AUTHORITY_TABLES)
        for (const operation of ["insert", "update", "delete"])
          expect(triggers).toContainEqual({
            tbl_name: table,
            name: `authority_revision_${table}_${operation}`,
          });
    } finally {
      database.close();
    }
  });

  it("[NL-4] raises the counter on authority writes and leaves it on unrelated writes", () => {
    expect(request("readAuthorityRevision")).toMatchObject({ ok: true, value: 0 });
    const writer = new Database(ipc.configuration.databasePath);
    try {
      writer.prepare("INSERT INTO owners (id, revision) VALUES ('nl4-owner', 0)").run();
      writer
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('nl4-agent', 'nl4-owner', 0)")
        .run();
      expect(request("readAuthorityRevision")).toMatchObject({ ok: true, value: 0 });
      writer
        .prepare(
          "INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at) VALUES ('setting', 'nl4-owner', 'nl4-agent', 1, '{}', '2026-10-26T00:00:00.000Z')",
        )
        .run();
      expect(request("readAuthorityRevision")).toMatchObject({ ok: true, value: 1 });
      writer.prepare("UPDATE product_state_records SET revision = 2 WHERE key = 'setting'").run();
      writer.prepare("DELETE FROM product_state_records WHERE key = 'setting'").run();
    } finally {
      writer.close();
    }
    expect(request("readAuthorityRevision")).toMatchObject({ ok: true, value: 3 });
  });
});

describe("SQLite Worker request and failure protocol", () => {
  it("acknowledges readiness and serializes an empty durable read", () => {
    expect(request("ready")).toMatchObject({
      ok: true,
      value: { writerSequence: ipc.configuration.writerSequence },
    });
    expect(request("read", { key: "missing" })).toMatchObject({ ok: true, value: undefined });
    expect(request("listPending", { limit: 10 })).toMatchObject({ ok: true, value: [] });
    expect(request("status")).toMatchObject({
      ok: true,
      value: { storageMode: "normal", busyTimeoutMs: 1, outboxPending: 0 },
    });
  });
  it("reports malformed operation payloads as persistence errors without killing the channel", () => {
    expect(request("read", null)).toMatchObject({
      ok: false,
      error: { kind: "persistence", code: "SQLITE_WORKER_ERROR" },
    });
    expect(request("ready")).toMatchObject({ ok: true });
  });
  it("turns a real SQLite writer lock into a retryable conflict", () => {
    const holder = new Database(ipc.configuration.databasePath);
    holder.exec("BEGIN IMMEDIATE");
    try {
      expect(
        request("deployment.save", {
          deployment: {
            id: "deployment",
            ownerId: "owner",
            agentId: "agent",
            revision: 1,
            status: "active",
            authorityEpoch: 1,
            fencingToken: 1,
            transferId: null,
          },
          expectedRevision: 0,
        }),
      ).toMatchObject({
        ok: false,
        error: {
          kind: "application",
          code: "PORT_CONFLICT",
          message: "SQLite writer remained busy",
          details: { sqliteCode: "SQLITE_BUSY" },
        },
      });
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(request("deployment.read", { deploymentId: "deployment" })).toMatchObject({
      ok: true,
      value: { revision: 0 },
    });
  });
});

describe("writes that arrive together", () => {
  it("share one trip to the disk, run in order, and are answered one by one", async () => {
    const before = await commitsInLog();
    const answers = requestTogether(add("first"), add("second"), add("refused", 1), add("third"));
    expect(answers).toMatchObject([
      { ok: true, value: { id: "first" } },
      { ok: true, value: { id: "second" } },
      { ok: false, error: { kind: "application", code: "PORT_CONFLICT" } },
      { ok: true, value: { id: "third" } },
    ]);
    expect((await commitsInLog()) - before).toBe(1);
    const outside = new Database(ipc.configuration.databasePath, { readonly: true });
    try {
      expect(outside.prepare(ADDED).pluck().all()).toEqual(["first", "second", "third"]);
    } finally {
      outside.close();
    }
  });

  it("answers only after the shared commit", () => {
    const seen: unknown[] = [];
    const outside = new Database(ipc.configuration.databasePath, { readonly: true });
    ipc.postMessage.mockImplementation(() => {
      seen.push(outside.prepare(ADDED).pluck().all());
    });
    try {
      requestTogether(add("first"), add("second"));
    } finally {
      ipc.postMessage.mockReset();
      outside.close();
    }
    expect(seen).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
  });

  it("each report a busy database when nothing could be stored, and store nothing", () => {
    const holder = new Database(ipc.configuration.databasePath);
    holder.exec("BEGIN IMMEDIATE");
    let answers: unknown[];
    try {
      answers = requestTogether(add("first"), add("second"));
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    const busy = {
      ok: false,
      error: { code: "PORT_CONFLICT", details: { sqliteCode: "SQLITE_BUSY" } },
    };
    expect(answers).toMatchObject([busy, busy]);
    expect(request("deployment.read", { deploymentId: "first" })).toMatchObject({
      ok: true,
      value: undefined,
    });
  });

  it("keep an opened transaction scope to its own writes", async () => {
    const before = await commitsInLog();
    const answers = requestTogether(
      add("first"),
      ["transaction.begin", {}],
      add("second"),
      ["transaction.rollback", {}],
      ["deployment.read", { deploymentId: "first" }],
      ["deployment.read", { deploymentId: "second" }],
    );
    expect(answers.map(({ ok }) => ok)).toEqual([true, true, true, true, true, true]);
    expect(answers.slice(-2)).toMatchObject([{ value: { id: "first" } }, { value: undefined }]);
    expect((await commitsInLog()) - before).toBe(1);
  });
});
