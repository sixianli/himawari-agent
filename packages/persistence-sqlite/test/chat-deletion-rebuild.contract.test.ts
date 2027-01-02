import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  NO_FILE_CHANGES,
  NO_MEMORY_CHANGES,
  NO_QUOTE_CHANGES,
  type PayloadRecord,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const AT = "2026-12-22T00:00:00.000Z";
const SCOPE = { ownerId: createOwnerId("o"), agentId: createAgentId("a") };
const TALK = createThreadId("t");
const CHANGES = {
  messageIds: ["owner-3"],
  memories: NO_MEMORY_CHANGES,
  files: NO_FILE_CHANGES,
  skills: NO_QUOTE_CHANGES,
};

let directory: string;
let database: ReturnType<typeof openQualifiedDatabase>;
let repository: SqliteProductStateRepository;

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  database
    .prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(row));
}

const scoped = (table: string, row: Record<string, unknown>) =>
  insert(table, { owner_id: "o", agent_id: "a", ...row });

function payload(ref: string) {
  scoped("payloads", {
    ref,
    classification: "private",
    storage_kind: "sqlite_blob",
    ciphertext: Buffer.from(ref),
    content_digest: `digest-${ref}`,
    lifecycle_state: "active",
    created_at: AT,
  });
  return ref;
}

const sealed = (ref: string, text: string) =>
  ({
    ref,
    dataClassification: "private",
    contentType: "application/json",
    ciphertext: Buffer.from(text),
    encryption: { algorithm: "test", keyRef: "test" },
    contentDigest: `digest-${ref}`,
    createdAt: AT,
  }) as unknown as PayloadRecord;

function round(first: number) {
  scoped("triggers", {
    id: `trigger-${first}`,
    thread_id: "t",
    idempotency_key: `${first}`,
    source_type: "user_message",
    source_id: `${first}`,
    payload_ref: payload(`ask-${first}`),
    source_proof_ref: "proof",
    occurred_at: AT,
  });
  scoped("runs", {
    id: `run-${first}`,
    thread_id: "t",
    session_id: "s",
    trigger_id: `trigger-${first}`,
    revision: 1,
    status: "completed",
    created_at: AT,
    updated_at: AT,
  });
  for (const [offset, role] of ["owner", "agent"].entries())
    scoped("thread_messages", {
      id: `${role}-${first}`,
      thread_id: "t",
      revision: 1,
      sequence: first + offset,
      role,
      content_ref: role === "owner" ? `ask-${first}` : payload(`answer-${first}`),
      classification: "private",
      committed_at: AT,
      run_id: `run-${first}`,
    });
}

const summarize = (firstSequence: number, lastSequence: number, messageCount: number) =>
  repository.memoryEpisodes().upsert({
    ...SCOPE,
    id: `day-${firstSequence}`,
    threadId: TALK,
    day: "2026-12-22",
    source: "day_summary",
    contentRef: payload(`summary-${firstSequence}-${lastSequence}-${messageCount}`),
    dataClassification: "private",
    firstSequence,
    lastSequence,
    messageCount,
    startedAt: AT,
    endedAt: AT,
    createdAt: AT,
    terms: [],
    embedding: null,
  });

const index = (firstSequence: number, lastSequence: number, messageCount: number) =>
  repository.conversationTurns().upsert({
    ...SCOPE,
    id: `turn-${firstSequence}`,
    threadId: TALK,
    day: "2026-12-22",
    dataClassification: "private",
    firstSequence,
    lastSequence,
    messageCount,
    startedAt: AT,
    endedAt: AT,
    indexedAt: AT,
    terms: [],
    embedding: null,
  });

const summaryDue = () => repository.memoryEpisodes().listUnsummarized({ ...SCOPE, limit: 10 });
const indexDue = () => repository.conversationTurns().listBehind({ ...SCOPE, limit: 10 });

async function trash() {
  const deletions = repository.chatDeletions();
  const { bundle, digest } = await deletions.collect({ ...SCOPE, ...CHANGES });
  await deletions.trash({
    ...SCOPE,
    ...CHANGES,
    deletionId: "deletion",
    digest,
    bundle: sealed("bundle", bundle),
    emptyPayload: sealed("deleted-content", ""),
    skillEvidence: [],
    requestedAt: AT,
    purgeAt: "2026-12-29T00:00:00.000Z",
    forgetMemories: true,
    deleteFiles: true,
    memoryCount: 0,
    fileCount: 0,
  });
  return bundle;
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-rebuild-"));
  const databasePath = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  database = openQualifiedDatabase(databasePath);
  insert("owners", { id: "o", revision: 0 });
  insert("agents", { id: "a", owner_id: "o", revision: 0 });
  insert("deployments", {
    id: "d",
    owner_id: "o",
    agent_id: "a",
    revision: 1,
    status: "active",
    authority_epoch: 1,
    fencing_token: 1,
  });
  scoped("threads", {
    id: "t",
    revision: 1,
    status: "open",
    created_at: AT,
    updated_at: AT,
  });
  for (const first of [1, 3, 5]) round(first);
  repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    minimumFreeBytes: 0,
    now: () => AT,
  });
  await summarize(1, 6, 6);
  for (const first of [1, 3, 5]) await index(first, first + 1, 2);
});

afterEach(async () => {
  await repository.close();
  database.close();
  await rm(directory, { recursive: true });
});

describe("[ADR-0375-D6] what is due again after a round is deleted", () => {
  it("asks for the day's summary again and takes only one written from what is left", async () => {
    expect(await summaryDue()).toEqual([]);
    await trash();
    expect(await summaryDue()).toMatchObject([
      { threadId: "t", summarizedThrough: 0, rebuildThrough: 6 },
    ]);
    await expect(summarize(1, 6, 6)).rejects.toMatchObject({ code: "PORT_CONFLICT" });
    expect(await summaryDue()).toHaveLength(1);
    await summarize(1, 6, 4);
    expect(await summaryDue()).toEqual([]);
  });

  it("asks for a round's place in search again once it is put back, and tells open phones", async () => {
    const revision = async () =>
      (await repository.threadRepository().read(SCOPE.ownerId, SCOPE.agentId, TALK))
        ?.removalRevision;
    expect(await indexDue()).toEqual([]);
    expect(await revision()).toBeUndefined();
    const bundle = await trash();
    expect(await indexDue()).toEqual([]);
    const afterDeleting = (await revision()) ?? 0;
    expect(afterDeleting).toBeGreaterThan(0);
    await repository.chatDeletions().restore({
      ...SCOPE,
      deletionId: "deletion",
      bundle,
      skillEvidence: [],
      settledAt: AT,
    });
    expect(await indexDue()).toMatchObject([{ indexedFrom: 3, rebuildThrough: 4 }]);
    await expect(index(3, 4, 1)).rejects.toMatchObject({ code: "PORT_CONFLICT" });
    await index(3, 4, 2);
    expect(await indexDue()).toEqual([]);
    expect(await revision()).toBeGreaterThan(afterDeleting);
  });
});
