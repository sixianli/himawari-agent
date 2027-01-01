import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolRecoveryWait } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { SqliteToolRecoveryOperations } from "../src/sqlite-tool-recovery-operations.ts";
import { callByName } from "./support/call-by-name.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const scope = { ownerId: "owner-recovery", agentId: "agent-recovery" };
const T0 = "2026-12-25T00:00:00.000Z";
const T1 = "2026-12-25T01:00:00.000Z";
const T2 = "2026-12-25T02:00:00.000Z";
const T3 = "2026-12-25T03:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function open() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-recovery-"));
  directories.push(directory);
  const file = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  const { ownerId, agentId } = scope;
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  for (const ref of ["words", "content"])
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
         VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'fixture', 'fixture-key',
           'active', ?, 'application/json')`,
      )
      .run(ref, ownerId, agentId, T0);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, status, revision, created_at, updated_at, origin)
       VALUES ('main', ?, ?, 'open', 0, ?, ?, 'owner')`,
    )
    .run(ownerId, agentId, T0, T0);
  for (const [sequence, [id, role]] of [
    ["asked", "owner"],
    ["answered", "agent"],
  ].entries())
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
           content_ref, classification, message_status, committed_at)
         VALUES (?, ?, ?, 'main', 1, ?, ?, 'words', 'private', 'committed', ?)`,
      )
      .run(id, ownerId, agentId, sequence + 1, role, T0);
  const operations = callByName(
    new SqliteToolRecoveryOperations(
      database,
      (code, message) => {
        throw new Error(`${code} ${message}`);
      },
      () => undefined,
    ),
  );
  const run = <T = ToolRecoveryWait | undefined>(
    operation: string,
    input: Record<string, unknown> = {},
  ) => operations.execute(`toolRecovery.${operation}`, { ...scope, ...input }) as T;
  const wait = (id: string, changed: Record<string, unknown> = {}) =>
    run<ToolRecoveryWait | "message_not_owners">("wait", {
      id,
      messageId: "asked",
      tool: "web_search",
      contentRef: "content",
      expiresAt: T3,
      nextTryAt: T1,
      now: T0,
      ...changed,
    });
  return { database, run, wait };
}

describe("[ADR-0400] a job waiting for a broken tool", () => {
  it("is listed as a table whose owner text stays in a protected payload", () => {
    expect(
      schemaCatalog
        .filter(({ table }) => table === "tool_recovery_waits")
        .map(({ encryption, productPort }) => [encryption, productPort]),
    ).toEqual([["payload_reference", "ToolRecoveryStorePort"]]);
  });

  it("keeps what is waited for, whose words asked, and until when; the same call twice is one wait", async () => {
    const { run, wait } = await open();
    const made = wait("w-1");
    expect(made).toEqual({
      id: "w-1",
      messageId: "asked",
      threadId: "main",
      messageRef: "words",
      tool: "web_search",
      contentRef: "content",
      status: "waiting",
      expiresAt: T3,
      tries: 0,
      trying: false,
      nextTryAt: T1,
      toldAt: null,
      createdAt: T0,
      updatedAt: T0,
    });
    expect(wait("w-1", { now: T1 })).toEqual(made);
    expect(run("list", { statuses: ["waiting"], limit: 10 })).toEqual([made]);
  });

  it("REVERSE: words that are not the owner's cannot start a wait", async () => {
    const { run, wait } = await open();
    expect(wait("w-1", { messageId: "answered" })).toBe("message_not_owners");
    expect(run("list", { statuses: ["waiting"], limit: 10 })).toEqual([]);
  });

  it("tries once at a time, and only when it is time", async () => {
    const { run, wait } = await open();
    wait("w-1");
    expect(run("startTry", { id: "w-1", now: T0 })).toBeUndefined();
    expect(run("startTry", { id: "w-1", now: T1 })).toMatchObject({ tries: 1, trying: true });
    expect(run("startTry", { id: "w-1", now: T1 })).toBeUndefined();
    expect(run("endTry", { id: "w-1", worked: false, nextTryAt: T2, now: T1 })).toMatchObject({
      status: "waiting",
      trying: false,
      nextTryAt: T2,
    });
    expect(run("startTry", { id: "w-1", now: T2 })).toMatchObject({ tries: 2, trying: true });
    expect(run("endTry", { id: "w-1", worked: true, nextTryAt: T3, now: T2 })).toMatchObject({
      status: "recovered",
      trying: false,
      toldAt: null,
    });
    expect(run<ToolRecoveryWait[]>("open", { limit: 1 }).map(({ id }) => id)).toEqual(["w-1"]);
    run("noteTold", { id: "w-1", now: T2 });
    wait("w-2", { now: T2 });
    expect(run<ToolRecoveryWait[]>("open", { limit: 1 }).map(({ id }) => id)).toEqual(["w-2"]);
    expect(run("read", { id: "w-1" })).toMatchObject({ status: "recovered", toldAt: T2 });
  });

  it("tries sooner when the same tool worked elsewhere, and leaves other tools alone", async () => {
    const { run, wait } = await open();
    wait("w-1");
    wait("w-2", { tool: "mail_read" });
    const just = "2026-12-24T23:59:00.000Z";
    expect(run<number>("hurry", { tool: "web_search", untouchedSince: just, now: T0 })).toBe(0);
    expect(run<number>("hurry", { tool: "web_search", untouchedSince: T0, now: T0 })).toBe(1);
    expect(run("startTry", { id: "w-1", now: T0 })).toMatchObject({ trying: true });
    expect(run("startTry", { id: "w-2", now: T0 })).toBeUndefined();
  });

  it("stops at the time it is no longer useful, even when a try comes back later", async () => {
    const { run, wait } = await open();
    wait("w-1");
    run("startTry", { id: "w-1", now: T1 });
    expect(run<number>("expire", { now: T2 })).toBe(0);
    expect(run<number>("expire", { now: T3 })).toBe(1);
    expect(run("endTry", { id: "w-1", worked: true, nextTryAt: T3, now: T3 })).toBeUndefined();
    expect(run("read", { id: "w-1" })).toMatchObject({ status: "expired", trying: false });
  });

  it("a cancelled wait is never tried again, and goes away with the words that asked", async () => {
    const { database, run, wait } = await open();
    wait("w-1");
    expect(run("cancel", { id: "w-1", now: T0 })).toMatchObject({ status: "cancelled" });
    expect(run("cancel", { id: "w-1", now: T0 })).toBeUndefined();
    expect(run("startTry", { id: "w-1", now: T2 })).toBeUndefined();
    database.prepare("DELETE FROM thread_messages WHERE id = 'asked'").run();
    expect(run("read", { id: "w-1" })).toBeUndefined();
  });
});
