import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type GatewayAuthenticationContext,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RuntimeRequest,
  THREAD_ARTIFACT_KINDS,
  THREAD_ARTIFACT_LIST_LIMIT,
  THREAD_ARTIFACT_ORIGINS,
  type ThreadArtifactRegistration,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, type ProductThreadMessage } from "@himawari-agent/domain";
import {
  FILE_LIST_KINDS,
  FILE_LIST_ORIGINS,
  FILE_LIST_PAGE_LIMIT,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { BrowserThreadFiles } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { classifiedThreadTitleReader } from "../../apps/agent-service/src/classified-thread-title.ts";
import { ProductionFilesControl } from "../../apps/agent-service/src/production-files-control.ts";
import { threadMessageFilesReader } from "../../apps/agent-service/src/production-message-files.ts";
import { ProductionUploadedFiles } from "../../apps/agent-service/src/production-uploaded-files.ts";
import { newProtector } from "./data-export-fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-thread-artifacts");
const AGENT_ID = createAgentId("agent-thread-artifacts");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-10-28T05:00:00.000Z";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function artifact(
  id: string,
  overrides: Partial<ThreadArtifactRegistration> = {},
): ThreadArtifactRegistration {
  return {
    id,
    threadId: "thread-1",
    runId: "run-1",
    toolCallId: `call-${id}`,
    source: "bash",
    path: "game/index.html",
    kind: "web",
    mediaType: "text/html",
    sizeBytes: 10,
    sha256: SHA_A,
    copyRef: `copy-${id}`,
    overlapped: false,
    createdAt: T0,
    ...overrides,
  };
}

describe("[FD-1] thread artifact storage", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const repositories: SqliteProductStateRepository[] = [];
  afterEach(async () => {
    await Promise.all(repositories.splice(0).map((repository) => repository.close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  it("[ADR-0376] finds what online computers made below the subthread that reported, once, and never a project's files", async () => {
    const { repository } = await open();
    const database = openQualifiedDatabase(
      path.join(directories.at(-1) as string, "product.sqlite"),
    );
    database.pragma("foreign_keys = OFF");
    const minute = (value: number) => `2026-10-28T05:${String(value).padStart(2, "0")}:00.000Z`;
    for (const [thread, parent] of [
      ["helper", "thread-1"],
      ["online", "helper"],
      ["project", "helper"],
    ] as const)
      database
        .prepare(
          `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
             opened_by_run_id, brief_ref, result_ref, classification, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'm', ?, 'run-1', 'brief', NULL, 'private', 'returned', ?, ?)`,
        )
        .run(thread, OWNER_ID, AGENT_ID, parent, thread, T0, T0);
    for (const kind of ["online", "project"]) {
      database
        .prepare(
          `INSERT INTO projects (id, owner_id, agent_id, name, kind, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(`p-${kind}`, OWNER_ID, AGENT_ID, kind, kind, T0);
      database
        .prepare(
          `INSERT INTO project_lines (thread_id, owner_id, agent_id, project_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(kind, OWNER_ID, AGENT_ID, `p-${kind}`, T0);
    }
    for (const [id, subthread, run, at] of [
      ["to-helper", "online", "run-helper", 10],
      ["first", "helper", "run-1", 20],
      ["second", "helper", "run-2", 40],
    ] as const)
      database
        .prepare(
          `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
             external_content, from_owner, priority, subthread_id, status, run_id, created_at, updated_at)
           VALUES (?, ?, ?, 'subthread_result', ?, '1', 0, 0, 5, ?, 'done', ?, ?, ?)`,
        )
        .run(id, OWNER_ID, AGENT_ID, `result:${id}`, subthread, run, minute(at), minute(at));
    database.close();
    const store = repository.threadArtifacts();
    for (const [id, threadId, at] of [
      ["early", "online", 5],
      ["late", "online", 30],
      ["code", "project", 5],
      ["not-yet", "online", 50],
    ] as const)
      await store.register({
        ...scope,
        artifact: artifact(id, { threadId, path: `${id}.csv`, createdAt: minute(at) }),
      });
    const found = await store.handedBack({ ...scope, runIds: ["run-1", "run-2", "run-3"] });
    expect(found.map(({ toRunId, artifact: made }) => [toRunId, made.id])).toEqual([
      ["run-1", "early"],
      ["run-2", "late"],
    ]);
  });

  async function open(titleRefs: Readonly<Record<string, string>> = {}) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-thread-artifacts-"));
    directories.push(stateRoot);
    const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    for (const thread of new Set(["thread-1", "thread-2", ...Object.keys(titleRefs)]))
      database
        .prepare(
          `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
           VALUES (?, ?, ?, 1, 'open', ?, ?)`,
        )
        .run(thread, OWNER_ID, AGENT_ID, T0, T0);
    database.pragma("foreign_keys = OFF");
    for (const [thread, ref] of Object.entries(titleRefs))
      database.prepare("UPDATE threads SET title_ref = ? WHERE id = ?").run(ref, thread);
    for (const [run, thread] of [
      ["run-1", "thread-1"],
      ["run-2", "thread-1"],
      ["run-3", "thread-2"],
    ])
      database
        .prepare(
          `INSERT INTO runs (
             id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, 'completed', ?, ?)`,
        )
        .run(run, OWNER_ID, AGENT_ID, thread, `session-${run}`, `trigger-${run}`, T0, T0);
    database.pragma("foreign_keys = ON");
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    repositories.push(repository);
    return { stateRoot, repository, store: repository.threadArtifacts() };
  }

  it("[FD-1] adds a version only when the content changes and replays the same call", async () => {
    const { repository, store } = await open();
    try {
      const first = await store.register({ ...scope, artifact: artifact("a1") });
      expect(first).toMatchObject({ created: true, artifact: { version: 1 } });
      expect(
        await store.register({
          ...scope,
          artifact: artifact("a1-again", { toolCallId: "call-a1" }),
        }),
      ).toMatchObject({ created: false, artifact: { id: "a1", version: 1 } });
      expect(
        await store.register({
          ...scope,
          artifact: artifact("a2", { runId: "run-2", createdAt: "2026-10-28T05:01:00.000Z" }),
        }),
      ).toMatchObject({ created: false, artifact: { id: "a1" } });
      const changed = await store.register({
        ...scope,
        artifact: artifact("a3", {
          runId: "run-2",
          sha256: SHA_B,
          overlapped: true,
          createdAt: "2026-10-28T05:02:00.000Z",
        }),
      });
      expect(changed).toMatchObject({
        created: true,
        artifact: { id: "a3", version: 2, overlapped: true, turn: 2 },
      });
      expect(first.artifact.turn).toBe(1);
      expect(
        (await store.versions({ ...scope, threadId: "thread-1", path: "game/index.html" })).map(
          ({ id, version }) => [id, version],
        ),
      ).toEqual([
        ["a1", 1],
        ["a3", 2],
      ]);
      expect(
        await store.latest({ ...scope, threadId: "thread-1", path: "game/index.html" }),
      ).toMatchObject({ id: "a3", sha256: SHA_B });
      const oversized = await store.register({
        ...scope,
        artifact: artifact("a4", {
          runId: "run-2",
          sha256: null,
          copyRef: null,
          sizeBytes: 40 * 1024 * 1024,
          createdAt: "2026-10-28T05:03:00.000Z",
        }),
      });
      expect(oversized).toMatchObject({
        created: true,
        artifact: { version: 3, copyRef: null, sha256: null },
      });
    } finally {
      await repository.close();
    }
  });

  it("[I-261216-dq00] 对话里的文件卡只挂在写完文件后这一轮说的第一句给主人看的话下面", async () => {
    const { stateRoot, repository, store } = await open();
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    database.pragma("foreign_keys = OFF");
    for (const [id, sequence, run, internal, committedAt] of [
      ["m817", 817, "run-1", 0, "2026-12-15T06:26:41.067Z"],
      ["m820", 820, "run-2", 0, "2026-12-15T09:11:04.381Z"],
      ["m821", 821, "run-2", 1, "2026-12-15T09:11:46.786Z"],
    ] as const)
      database
        .prepare(
          `INSERT INTO thread_messages (
             id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
             classification, committed_at, turn_id, run_id, message_status, internal
           ) VALUES (?, ?, ?, 'thread-1', 1, ?, 'agent', ?, 'private', ?, ?, ?, 'committed', ?)`,
        )
        .run(
          id,
          OWNER_ID,
          AGENT_ID,
          sequence,
          `said:${id}`,
          committedAt,
          `turn-${run}`,
          run,
          internal,
        );
    database.prepare("UPDATE threads SET message_watermark = 821 WHERE id = 'thread-1'").run();
    database.close();
    await store.register({
      ...scope,
      artifact: artifact("yard-v1", {
        path: "yard-defense.html",
        createdAt: "2026-12-15T06:26:37.106Z",
      }),
    });
    await store.register({
      ...scope,
      artifact: artifact("yard-v2", {
        runId: "run-2",
        path: "yard-defense.html",
        sha256: SHA_B,
        createdAt: "2026-12-15T09:11:35.839Z",
      }),
    });
    const threads = repository.threadRepository();
    const messages = await threads.listMessages(OWNER_ID, AGENT_ID, "thread-1" as never, 0, 200);
    expect(messages.map((message) => message.id)).toEqual(["m817", "m820"]);
    const files = await threadMessageFilesReader(store, threads).files({
      ...scope,
      threadId: "thread-1",
      messages,
    });
    expect(files.get("m817")?.map((file) => file.fileId)).toEqual(["yard-v1"]);
    expect(files.has("m820")).toBe(false);
  });

  it("[I-261216-l8rv] 扣在草稿里等同意的改动：同一次调用只记一次，同一路径的新扣留取代旧的，回答只认一次", async () => {
    const { repository, store } = await open();
    try {
      const held = {
        id: "held-1",
        threadId: "thread-1",
        runId: "run-1",
        toolCallId: "call-rm",
        approvalId: "approval-1",
        path: "plants-vs-zombies.html",
        kind: "deleted" as const,
        beforeArtifactId: "a1",
        sha256Before: SHA_A,
        sha256After: null,
        sizeBytes: null,
        proposedCopyRef: null,
        createdAt: T0,
        expiresAt: "2026-10-29T05:00:00.000Z",
      };
      const first = await store.hold({ ...scope, change: held });
      expect(first).toMatchObject({ created: true, change: { state: "pending", settledAt: null } });
      expect((await store.hold({ ...scope, change: held })).created).toBe(false);
      expect(await store.held({ ...scope, approvalId: "approval-1" })).toMatchObject({
        path: "plants-vs-zombies.html",
        kind: "deleted",
      });

      const later = "2026-10-28T06:00:00.000Z";
      await store.hold({
        ...scope,
        change: {
          ...held,
          id: "held-2",
          approvalId: "approval-2",
          runId: "run-2",
          kind: "modified",
          sha256After: SHA_B,
          sizeBytes: 12,
          proposedCopyRef: "copy-held-2",
          createdAt: later,
        },
      });
      expect(await store.held({ ...scope, approvalId: "approval-1" })).toMatchObject({
        state: "replaced",
        settledAt: later,
      });

      const applied = await store.settleHeld({
        ...scope,
        id: "held-2",
        state: "applied",
        settledAt: later,
      });
      expect(applied).toMatchObject({
        state: "applied",
        sizeBytes: 12,
        proposedCopyRef: "copy-held-2",
      });
      expect(
        await store.settleHeld({ ...scope, id: "held-2", state: "dropped", settledAt: later }),
      ).toMatchObject({ state: "applied" });
      await expect(
        store.hold({
          ...scope,
          change: { ...held, id: "held-3", approvalId: "approval-3", sha256After: SHA_B },
        }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("[FD-1] hides a file after it is deleted and registers it again when it comes back", async () => {
    const { repository, store } = await open();
    try {
      await store.register({ ...scope, artifact: artifact("d1", { path: "a.docx" }) });
      await store.register({ ...scope, artifact: artifact("d2", { path: "b.docx" }) });
      expect(
        await store.markDeleted({
          ...scope,
          threadId: "thread-1",
          paths: ["a.docx", "missing.docx"],
          deletedAt: "2026-10-28T05:05:00.000Z",
          runId: "run-1",
          toolCallId: "call-rm",
        }),
      ).toBe(1);
      const page = await store.list({
        ...scope,
        threadId: "thread-1",
        kind: null,
        search: null,
        before: null,
        limit: 50,
      });
      expect(
        page.items
          .map(({ path, deletedAt, deletedRunId, deletedToolCallId }) => [
            path,
            deletedAt !== null,
            deletedRunId,
            deletedToolCallId,
          ])
          .sort(),
      ).toEqual([
        ["a.docx", true, "run-1", "call-rm"],
        ["b.docx", false, null, null],
      ]);
      const back = await store.register({
        ...scope,
        artifact: artifact("d3", { path: "a.docx", runId: "run-2", toolCallId: "call-d3" }),
      });
      expect(back).toMatchObject({
        created: true,
        artifact: { version: 2, deletedAt: null },
      });
      expect(
        await store.markDeleted({
          ...scope,
          threadId: "thread-2",
          paths: ["a.docx"],
          deletedAt: "2026-10-28T05:06:00.000Z",
          runId: "run-1",
          toolCallId: "call-rm",
        }),
      ).toBe(0);
    } finally {
      await repository.close();
    }
  });

  it("[FD-1] lists newest first across conversations with kind, name and page filters", async () => {
    const { repository, store } = await open();
    try {
      await store.register({ ...scope, artifact: artifact("w1") });
      await store.register({
        ...scope,
        artifact: artifact("i1", {
          path: "out/chart.png",
          kind: "image",
          mediaType: "image/png",
          createdAt: "2026-10-28T05:01:00.000Z",
        }),
      });
      await store.register({
        ...scope,
        artifact: artifact("d1", {
          runId: "run-3",
          threadId: "thread-2",
          path: "notes/100%_plan.md",
          kind: "document",
          mediaType: "text/markdown",
          createdAt: "2026-10-28T05:02:00.000Z",
        }),
      });
      const all = await store.list({
        ...scope,
        threadId: null,
        kind: null,
        search: null,
        before: null,
        limit: 2,
      });
      expect(all.items.map(({ id }) => id)).toEqual(["d1", "i1"]);
      expect(all.nextCursor).not.toBeNull();
      const rest = await store.list({
        ...scope,
        threadId: null,
        kind: null,
        search: null,
        before: all.nextCursor,
        limit: 2,
      });
      expect(rest).toMatchObject({ items: [{ id: "w1" }], nextCursor: null });
      expect(
        (
          await store.list({
            ...scope,
            threadId: "thread-1",
            kind: null,
            search: null,
            before: null,
            limit: 10,
          })
        ).items.map(({ id }) => id),
      ).toEqual(["i1", "w1"]);
      expect(
        (
          await store.list({
            ...scope,
            threadId: null,
            kind: "image",
            search: null,
            before: null,
            limit: 10,
          })
        ).items.map(({ id }) => id),
      ).toEqual(["i1"]);
      expect(
        (
          await store.list({
            ...scope,
            threadId: null,
            kind: null,
            search: "100%",
            before: null,
            limit: 10,
          })
        ).items.map(({ id }) => id),
      ).toEqual(["d1"]);
      await expect(
        store.list({ ...scope, threadId: null, kind: null, search: null, before: "x", limit: 10 }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("[iOS] 网关文件列表：主人全部对话的文件按时间从新到旧分页，和网页文件列表同一份数据", async () => {
    const { repository, store } = await open({
      "thread-1": "title-thread-1",
      "thread-2": "title-thread-2",
      "thread-private": "title-private",
      "thread-restricted": "title-restricted",
      "thread-blank": "title-blank",
      "thread-json": "title-json",
    });
    try {
      const protector = newProtector();
      const titles = repository.payloadStore(OWNER_ID, AGENT_ID);
      const title = async (
        ref: string,
        text: string,
        dataClassification: "public" | "private" | "sensitive" | "restricted",
        contentType = "text/plain",
      ) => {
        await titles.put(
          await protector.protect({
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            ref,
            dataClassification,
            contentType,
            plaintext: new TextEncoder().encode(text),
            createdAt: T0,
          } as never),
        );
      };
      await title("title-thread-1", "  周五\u0007去大阪  ", "public");
      await title("title-thread-2", "体检结果", "sensitive");
      await title("title-private", "体检结果", "private");
      await title("title-restricted", "体检结果", "restricted");
      await title("title-blank", "   ", "public");
      await title("title-json", "体检结果", "public", "application/json");
      await store.register({ ...scope, artifact: artifact("w1") });
      await store.register({
        ...scope,
        artifact: artifact("u1", {
          source: "upload",
          path: "uploads/bad\u0007name.png",
          kind: "image",
          mediaType: "image/png",
          copyRef: null,
          createdAt: "2026-10-28T05:01:00.000Z",
        }),
      });
      await store.register({
        ...scope,
        artifact: artifact("d1", {
          runId: "run-3",
          threadId: "thread-2",
          path: "notes/plan.md",
          kind: "document",
          mediaType: "text/markdown",
          createdAt: "2026-10-28T05:02:00.000Z",
        }),
      });
      await store.markDeleted({
        ...scope,
        threadId: "thread-2",
        paths: ["notes/plan.md"],
        deletedAt: "2026-10-28T05:03:00.000Z",
        runId: "run-1",
        toolCallId: "call-rm",
      });
      const threadTitle = classifiedThreadTitleReader({
        configuration: scope,
        threads: repository.threadRepository(),
        payloads: titles,
        protector,
      });
      const control = new ProductionFilesControl({
        configuration: scope,
        store,
        labels: repository.fileLabels(),
        threadTitle,
        clock: { now: () => T0 },
      });
      const signedIn = {
        authentication: {
          ownerId: OWNER_ID,
          subjectId: OWNER_ID,
          deviceId: "device-phone",
          authenticatedAt: T0,
          authenticationRef: "authentication:phone",
        },
      } as never;
      const query = (payload: Record<string, unknown>, ownerId: string = OWNER_ID) =>
        gatewayV2MessageSchema.parse({
          schemaVersion: "gateway.v2",
          kind: "query",
          type: "files.list.read",
          messageId: "message-files",
          correlationId: "correlation-files",
          causationId: null,
          dataClassification: "private",
          risk: "low",
          authorizationRef: null,
          scope: { ownerId, agentId: AGENT_ID },
          authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
          actor: { actorType: "owner", actorId: ownerId },
          payload: { kind: null, origin: null, before: null, search: null, limit: 2, ...payload },
        });
      const read = async (payload: Record<string, unknown>) => {
        const snapshot = gatewayV2MessageSchema.parse(
          await control.query(query(payload) as never, signedIn),
        );
        if (snapshot.type !== "files.list.snapshot") throw new Error("snapshot");
        return snapshot.payload;
      };
      const first = await read({});
      expect(first.files).toEqual([
        {
          fileId: "d1",
          threadId: "thread-2",
          threadTitle: "体检结果",
          name: "plan.md",
          title: null,
          section: "files",
          kind: "document",
          origin: "generated",
          mediaType: "text/markdown",
          sizeBytes: 10,
          version: 1,
          createdAt: "2026-10-28T05:02:00.000Z",
          deleted: true,
          contentPath: "/api/device/v1/files/content/d1",
        },
        {
          fileId: "u1",
          threadId: "thread-1",
          threadTitle: "周五\uFFFD去大阪",
          name: "bad\uFFFDname.png",
          title: null,
          section: "photos",
          kind: "image",
          origin: "uploaded",
          mediaType: "image/png",
          sizeBytes: 10,
          version: 1,
          createdAt: "2026-10-28T05:01:00.000Z",
          deleted: false,
          contentPath: null,
        },
      ]);
      expect(first.nextCursor).not.toBeNull();
      const rest = await read({ before: first.nextCursor });
      expect(rest.files.map(({ fileId }) => fileId)).toEqual(["w1"]);
      expect(rest.nextCursor).toBeNull();
      expect((await read({ kind: "image", limit: 10 })).files.map(({ fileId }) => fileId)).toEqual([
        "u1",
      ]);
      expect(
        (await read({ origin: "generated", limit: 10 })).files.map(({ fileId }) => fileId),
      ).toEqual(["d1", "w1"]);
      expect((await read({ search: "plan", limit: 10 })).files.map(({ fileId }) => fileId)).toEqual(
        ["d1"],
      );
      expect((await read({ search: "tokyo", limit: 10 })).files).toEqual([]);
      await expect(
        control.query(query({}, "someone-else") as never, signedIn),
      ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
      await expect(control.query(query({}) as never)).rejects.toMatchObject({
        code: "PORT_NOT_AUTHORITATIVE",
      });
      const otherOwner = { authentication: { ownerId: "someone-else" } } as never;
      await expect(control.query(query({}) as never, otherOwner)).rejects.toMatchObject({
        code: "PORT_NOT_AUTHORITATIVE",
      });
      const otherAgent = {
        ...(query({}) as object),
        scope: { ownerId: OWNER_ID, agentId: "agent-other" },
      };
      await expect(control.query(otherAgent as never, signedIn)).rejects.toMatchObject({
        code: "PORT_NOT_AUTHORITATIVE",
      });
      expect(await threadTitle("thread-private")).toBe("体检结果");
      expect(await threadTitle("thread-restricted")).toBeNull();
      expect(await threadTitle("thread-blank")).toBeNull();
      expect(await threadTitle("thread-json")).toBeNull();
      expect(await threadTitle("thread-missing")).toBeNull();
      expect([...FILE_LIST_KINDS]).toEqual([...THREAD_ARTIFACT_KINDS]);
      expect([...FILE_LIST_ORIGINS]).toEqual([...THREAD_ARTIFACT_ORIGINS]);
      expect(FILE_LIST_PAGE_LIMIT).toBeLessThanOrEqual(THREAD_ARTIFACT_LIST_LIMIT);
      expect(() => query({ before: "not a cursor" })).toThrow();
      expect(() => query({ limit: 101 })).toThrow();
      expect(() => query({ kind: "video" })).toThrow();
    } finally {
      await repository.close();
    }
  });

  it("[iOS] 网关文件列表：同一对话里同一路径的多个版本只占一行，最新版在前，旧版从版本查询里取", async () => {
    const { repository, store } = await open();
    try {
      await store.register({
        ...scope,
        artifact: artifact("g1", {
          path: "game/a.py",
          sha256: SHA_A,
          createdAt: "2026-10-28T05:01:00.000Z",
        }),
      });
      await store.register({
        ...scope,
        artifact: artifact("g2", {
          runId: "run-2",
          path: "game/a.py",
          sha256: SHA_B,
          createdAt: "2026-10-28T05:02:00.000Z",
        }),
      });
      await store.register({
        ...scope,
        artifact: artifact("g3", {
          runId: "run-3",
          threadId: "thread-2",
          path: "game/a.py",
          sha256: SHA_A,
          createdAt: "2026-10-28T05:03:00.000Z",
        }),
      });
      const control = new ProductionFilesControl({
        configuration: scope,
        store,
        labels: repository.fileLabels(),
        threadTitle: async () => null,
        clock: { now: () => T0 },
      });
      const signedIn = { authentication: { ownerId: OWNER_ID } } as never;
      const message = (type: string, payload: Record<string, unknown>) =>
        gatewayV2MessageSchema.parse({
          schemaVersion: "gateway.v2",
          kind: "query",
          type,
          messageId: "message-versions",
          correlationId: "correlation-versions",
          causationId: null,
          dataClassification: "private",
          risk: "low",
          authorizationRef: null,
          scope,
          authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
          actor: { actorType: "owner", actorId: OWNER_ID },
          payload,
        });
      const list = gatewayV2MessageSchema.parse(
        await control.query(
          message("files.list.read", {
            kind: null,
            origin: null,
            before: null,
            search: null,
            limit: 10,
          }) as never,
          signedIn,
        ),
      );
      if (list.type !== "files.list.snapshot") throw new Error(list.type);
      expect(list.payload.files.map(({ fileId, version }) => [fileId, version])).toEqual([
        ["g3", 1],
        ["g2", 2],
      ]);
      const versions = gatewayV2MessageSchema.parse(
        await control.query(message("files.versions.read", { fileId: "g1" }) as never, signedIn),
      );
      if (versions.type !== "files.versions.snapshot") throw new Error(versions.type);
      expect(versions.payload.versions.map(({ fileId, version }) => [fileId, version])).toEqual([
        ["g2", 2],
        ["g1", 1],
      ]);
      await expect(
        control.query(message("files.versions.read", { fileId: "missing" }) as never, signedIn),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("[iOS] 网关文件差异：默认比这一轮之前的最后一版，也能指定任意旧版；按行分段、带 3 行上下文、成对的行标出改了哪几个字，图片并排、太大和没副本的不算差异", async () => {
    const { repository, store } = await open();
    try {
      const protector = newProtector();
      const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
      const saved = async (ref: string, bytes: Uint8Array) =>
        payloads.put(
          await protector.protect({
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            ref,
            dataClassification: "private",
            contentType: "application/octet-stream",
            plaintext: bytes,
            createdAt: T0,
          } as never),
        );
      const page = (edit: (lines: string[]) => void) => {
        const lines = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 行`);
        lines[4] = "<title>向日葵花园</title>";
        lines[9] = "const speed = 2;";
        edit(lines);
        return `${lines.join("\n")}\n`;
      };
      const secondEdit = (lines: string[]) => {
        lines[4] = "<title>向日葵后院</title>";
        lines[9] = "const speed = 3;";
        lines.splice(17, 1);
        lines.splice(15, 0, "const night = true;");
      };
      const texts = {
        v1: page(() => {}),
        v2: page(secondEdit),
        v3: page((lines) => {
          secondEdit(lines);
          lines[0] = "<!doctype html>";
        }),
      };
      const bytes = (text: string) => new TextEncoder().encode(text);
      const versions = [
        ["d1", "copy-d1", texts.v1, "run-1", "2026-10-28T05:01:00.000Z"],
        ["d2", "copy-d2", texts.v2, "run-2", "2026-10-28T05:02:00.000Z"],
        ["d3", "copy-d3", texts.v3, "run-2", "2026-10-28T05:03:00.000Z"],
      ] as const;
      for (const [id, copyRef, text, runId, createdAt] of versions) {
        await saved(copyRef, bytes(text));
        await store.register({
          ...scope,
          artifact: artifact(id, {
            runId,
            copyRef,
            sizeBytes: bytes(text).byteLength,
            sha256: id.repeat(32),
            createdAt,
          }),
        });
      }
      const png = (seed: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, seed, 0xff]);
      for (const [id, seed, createdAt] of [
        ["p1", 1, "2026-10-28T05:04:00.000Z"],
        ["p2", 2, "2026-10-28T05:05:00.000Z"],
      ] as const) {
        await saved(`copy-${id}`, png(seed));
        await store.register({
          ...scope,
          artifact: artifact(id, {
            runId: id === "p1" ? "run-1" : "run-2",
            path: "game/cover.png",
            kind: "image",
            mediaType: "image/png",
            sizeBytes: 7,
            sha256: `${seed}`.repeat(64),
            createdAt,
          }),
        });
      }
      await store.register({
        ...scope,
        artifact: artifact("m1", { path: "notes.md", copyRef: "copy-missing", createdAt: T0 }),
      });
      await store.register({
        ...scope,
        artifact: artifact("m2", {
          path: "notes.md",
          copyRef: "copy-missing-2",
          sha256: SHA_B,
          createdAt: "2026-10-28T05:06:00.000Z",
        }),
      });
      const control = (maximumBytes?: number) =>
        new ProductionFilesControl({
          configuration: {
            ...scope,
            ...(maximumBytes === undefined
              ? {}
              : { runPolicy: { fileDiff: { maximumBytes, timeoutMilliseconds: 2000 } } }),
          } as never,
          store,
          labels: repository.fileLabels(),
          contentSearch: { payloads: () => payloads, protector },
          threadTitle: async () => "做个小游戏",
          clock: { now: () => T0 },
        });
      const signedIn = { authentication: { ownerId: OWNER_ID } } as never;
      const diff = async (fileId: string, baseFileId: string | null, maximumBytes?: number) => {
        const snapshot = gatewayV2MessageSchema.parse(
          await control(maximumBytes).query(
            gatewayV2MessageSchema.parse({
              schemaVersion: "gateway.v2",
              kind: "query",
              type: "files.diff.read",
              messageId: "message-diff",
              correlationId: "correlation-diff",
              causationId: null,
              dataClassification: "private",
              risk: "low",
              authorizationRef: null,
              scope,
              authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
              actor: { actorType: "owner", actorId: OWNER_ID },
              payload: { fileId, baseFileId },
            }) as never,
            signedIn,
          ),
        );
        if (snapshot.type !== "files.diff.snapshot") throw new Error(snapshot.type);
        return snapshot.payload;
      };
      const shown = (payload: Awaited<ReturnType<typeof diff>>) =>
        payload.hunks.flatMap((hunk) =>
          hunk.lines.map((line) => [
            line.change,
            line.oldNumber,
            line.newNumber,
            line.parts.map((part) => (part.changed ? `[${part.text}]` : part.text)).join(""),
          ]),
        );

      const second = await diff("d2", null);
      expect([second.kind, second.before?.fileId, second.after.fileId]).toEqual([
        "lines",
        "d1",
        "d2",
      ]);
      expect([second.before?.version, second.after.version]).toEqual([1, 2]);
      expect([second.added, second.removed, second.beforeLineCount, second.afterLineCount]).toEqual(
        [3, 3, 20, 20],
      );
      expect(second.after.threadTitle).toBe("做个小游戏");
      expect(shown(second)).toEqual([
        ["context", 2, 2, "第 2 行"],
        ["context", 3, 3, "第 3 行"],
        ["context", 4, 4, "第 4 行"],
        ["removed", 5, null, "<title>向日葵[花园]</title>"],
        ["added", null, 5, "<title>向日葵[后院]</title>"],
        ["context", 6, 6, "第 6 行"],
        ["context", 7, 7, "第 7 行"],
        ["context", 8, 8, "第 8 行"],
        ["context", 9, 9, "第 9 行"],
        ["removed", 10, null, "const speed = [2];"],
        ["added", null, 10, "const speed = [3];"],
        ["context", 11, 11, "第 11 行"],
        ["context", 12, 12, "第 12 行"],
        ["context", 13, 13, "第 13 行"],
        ["context", 14, 14, "第 14 行"],
        ["context", 15, 15, "第 15 行"],
        ["added", null, 16, "const night = true;"],
        ["context", 16, 17, "第 16 行"],
        ["context", 17, 18, "第 17 行"],
        ["removed", 18, null, "第 18 行"],
        ["context", 19, 19, "第 19 行"],
        ["context", 20, 20, "第 20 行"],
      ]);

      const third = await diff("d3", "d2");
      expect([third.before?.fileId, third.added, third.removed]).toEqual(["d2", 1, 1]);
      expect(shown(third)).toEqual([
        ["removed", 1, null, "第 1 行"],
        ["added", null, 1, "<!doctype html>"],
        ["context", 2, 2, "第 2 行"],
        ["context", 3, 3, "第 3 行"],
        ["context", 4, 4, "第 4 行"],
      ]);

      const thisRound = await diff("d3", null);
      expect(thisRound.before?.fileId).toBe("d1");
      const sinceFirst = await diff("d3", "d1");
      expect([sinceFirst.before?.fileId, sinceFirst.added, sinceFirst.removed]).toEqual([
        "d1",
        4,
        4,
      ]);

      const first = await diff("d1", null);
      expect([first.kind, first.before, first.added, first.removed]).toEqual([
        "lines",
        null,
        20,
        0,
      ]);
      expect(
        first.hunks.flatMap((hunk) => hunk.lines).every((line) => line.change === "added"),
      ).toBe(true);

      const image = await diff("p2", null);
      expect([image.kind, image.before?.fileId, image.hunks]).toEqual(["side_by_side", "p1", []]);
      expect(image.before?.contentPath).toMatch(/p1$/);
      expect(image.after.contentPath).toMatch(/p2$/);

      expect((await diff("d2", null, texts.v1.length - 1)).kind).toBe("too_large");
      expect((await diff("d2", null, texts.v1.length - 1)).hunks).toEqual([]);
      expect((await diff("m2", null)).kind).toBe("unavailable");

      await expect(diff("d2", "p1")).rejects.toThrow();
      await expect(diff("d2", "d2")).rejects.toThrow();
      await expect(diff("missing", null)).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("[UI-32] records the files the owner attached to a message and serves an image as an image", async () => {
    const { repository, store } = await open();
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      const payloads: Record<string, { ref: string; contentType: string; text: string }> = {
        "message-1": {
          ref: "message-1",
          contentType: "text/plain",
          text: [
            "看看这张图和报告",
            '<file name="IMG_0412.jpg" ref="image-1" bytes="7" kind="image"/>',
            '<file name="报告.pdf" ref="text-1" bytes="2048" kind="pdf" truncated="1"/>',
            '<file name="notes.md" ref="text-2" bytes="5" kind="text"/>',
          ].join("\n\n"),
        },
        "image-1": {
          ref: "image-1",
          contentType: "text/x-himawari-image",
          text: `data:image/png;base64,${png.toString("base64")}`,
        },
        "text-2": { ref: "text-2", contentType: "text/x-himawari-attachment", text: "# hi\n" },
      };
      const protector = {
        unprotect: async ({ payload }: { payload: { ref: string } }) =>
          new TextEncoder().encode(payloads[payload.ref]?.text ?? ""),
      } as unknown as PayloadProtectorPort;
      const payloadStore = {
        get: async (ref: string) => payloads[ref],
      } as unknown as PayloadStorePort;
      let next = 0;
      const uploads = new ProductionUploadedFiles({
        threads: {
          listMessages: async () => [
            {
              role: "owner",
              runId: "run-2",
              status: "committed",
              contentRef: "message-1",
              sequence: 3,
              committedAt: "2026-10-28T05:09:00.000Z",
            } as unknown as ProductThreadMessage,
          ],
          readFoldedOwnerMessages: async () => [],
          readCommittedMessagesByIds: async () => [],
        },
        payloads: payloadStore,
        protector,
        store,
        ids: { next: (scope: string) => `${scope}-${++next}` },
        now: () => T0,
      });
      const request = {
        ...scope,
        threadId: "thread-1",
        runId: "run-2",
      } as unknown as RuntimeRequest;
      await uploads.start(request);
      await uploads.start(request);
      const query = {
        ...scope,
        threadId: null,
        kind: null,
        search: null,
        before: null,
        limit: 10,
      } as const;
      const uploaded = (await store.list({ ...query, origin: "uploaded" })).items;
      expect(uploaded.map(({ path, kind, source, turn }) => [path, kind, source, turn])).toEqual([
        ["notes.md", "document", "upload", 2],
        ["报告.pdf.txt", "document", "upload", 2],
        ["IMG_0412.jpg", "image", "upload", 2],
      ]);
      expect((await store.list({ ...query, origin: "generated" })).items).toEqual([]);
      const files = new BrowserThreadFiles({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        store,
        payloads: () => payloadStore,
        protector,
      });
      const image = uploaded.find(({ kind }) => kind === "image");
      if (!image) throw new Error("missing uploaded image");
      const content = await files.content({
        authentication: null as unknown as GatewayAuthenticationContext,
        agentId: AGENT_ID,
        fileId: image.id,
      });
      expect(content).toMatchObject({ mediaType: "image/png" });
      expect(Buffer.from(content.bytes)).toEqual(png);
    } finally {
      await repository.close();
    }
  });
});
