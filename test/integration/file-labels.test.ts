import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ThreadArtifactRegistration } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  type FileLabelCall,
  ProductionFileLabels,
} from "../../apps/agent-service/src/production-file-labels.ts";
import { ProductionFilesControl } from "../../apps/agent-service/src/production-files-control.ts";
import type { MemoryWorkRequest } from "../../apps/agent-service/src/production-memory-background.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { newProtector } from "./data-export-fixture.ts";

const ownerId = createOwnerId("owner-file-labels");
const agentId = createAgentId("agent-file-labels");
const scope = { ownerId, agentId };
const NOW = "2026-12-22T05:00:00.000Z";

interface AskedFile {
  readonly id: string;
  readonly name: string;
  readonly by: string;
  readonly title: string | null;
  readonly opening: string | null;
}

describe("titles and roles of files", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function setup() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-file-labels-"));
    cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
    const databasePath = path.join(stateRoot, "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const database = openQualifiedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES ('thread-1', ?, ?, 1, 'open', ?, ?)`,
      )
      .run(ownerId, agentId, NOW, NOW);
    database.pragma("foreign_keys = OFF");
    for (const [run, status] of [
      ["run-1", "completed"],
      ["run-2", "running"],
      ["run-3", "completed"],
    ])
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at) VALUES (?, ?, ?, 'thread-1', ?, ?, 1, ?, ?, ?)`,
        )
        .run(run, ownerId, agentId, `session-${run}`, `trigger-${run}`, status, NOW, NOW);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    cleanups.push(() => repository.close());
    const protector = newProtector();
    const payloads = repository.payloadStore(ownerId, agentId);
    const save = async (id: string, file: Partial<ThreadArtifactRegistration>, text?: string) => {
      const plaintext = new TextEncoder().encode(text ?? "");
      if (text !== undefined)
        await payloads.put(
          await protector.protect({
            ...scope,
            ref: `copy-${id}`,
            contentType: "application/octet-stream",
            dataClassification: "private",
            plaintext,
            createdAt: NOW,
          }),
        );
      await repository.threadArtifacts().register({
        ...scope,
        artifact: {
          id,
          threadId: "thread-1",
          runId: "run-1",
          toolCallId: `call-${id}`,
          source: "write",
          path: `${id}.txt`,
          kind: "document",
          mediaType: "text/plain",
          sizeBytes: plaintext.byteLength,
          sha256: null,
          copyRef: text === undefined ? null : `copy-${id}`,
          overlapped: false,
          createdAt: NOW,
          ...file,
        },
      });
    };
    const calls: { files: readonly AskedFile[]; call: FileLabelCall }[] = [];
    const answers: ((files: readonly AskedFile[]) => unknown)[] = [];
    const labels = new ProductionFileLabels({
      labels: repository.fileLabels(),
      payloads,
      protector,
      clock: { now: () => NOW },
      assertActive: async () => undefined,
      externalTag: async () => (kind) => kind,
      generate: async (_request, prompt, call) => {
        const files = (
          JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as { files: AskedFile[] }
        ).files;
        calls.push({ files, call });
        const answer = answers.shift();
        if (!answer) throw new Error("UNEXPECTED_CALL");
        return JSON.stringify({ files: answer(files) });
      },
    });
    const control = new ProductionFilesControl({
      configuration: scope as never,
      store: repository.threadArtifacts(),
      labels: repository.fileLabels(),
      contentSearch: { payloads: () => payloads, protector },
      threadTitle: async () => null,
      clock: { now: () => NOW },
    });
    const listed = async (section: string | null, search: string | null = null) => {
      const snapshot = gatewayV2MessageSchema.parse(
        await control.query(
          gatewayV2MessageSchema.parse({
            schemaVersion: "gateway.v2",
            kind: "query",
            type: "files.section.read",
            messageId: "message-files",
            correlationId: "correlation-files",
            causationId: null,
            dataClassification: "private",
            risk: "low",
            authorizationRef: null,
            scope,
            authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
            actor: { actorType: "owner", actorId: ownerId },
            payload: { section, before: null, limit: 50, search },
          }) as never,
          { authentication: { ownerId } } as never,
        ),
      );
      if (snapshot.type !== "files.section.snapshot") throw new Error(snapshot.type);
      return snapshot.payload.files
        .map((file) => `${file.section}|${file.name}|${file.title}`)
        .sort();
    };
    const run = () => labels.run({ ...scope } as MemoryWorkRequest);
    return { save, calls, answers, run, listed, labels };
  }

  it("[ADR-0385] puts every file in exactly one part and names it by its own title first", async () => {
    const { save, calls, answers, run, listed, labels } = await setup();
    await save(
      "page",
      { path: "out/global-brief-2026-12-19.html", kind: "web", mediaType: "text/html" },
      "<title>全球简报</title><body>正文",
    );
    await save("script", { path: "make.py", kind: "code", mediaType: "text/x-python" }, "print(1)");
    await save("note", { path: "note.txt" }, "关西机场到大阪站怎么走");
    await save("photo", {
      source: "upload",
      path: "IMG_0001.jpg",
      kind: "image",
      mediaType: "image/jpeg",
    });
    await save("chart", { path: "chart.png", kind: "image", mediaType: "image/png" });
    await save("busy", { path: "busy.txt", runId: "run-2" }, "还在写");
    const before = await listed(null);
    expect(before).toHaveLength(6);
    expect((await listed("photos")).length + (await listed("files")).length).toBe(6);
    expect(await listed("working")).toEqual([]);
    expect((await labels.backlog(scope)).kind).toBe("queue");

    answers.push((files) =>
      files.map(({ id }) => ({
        id,
        title: { page: "模型另起的名字", script: null, note: "去大阪站的路线", chart: "气温图" }[
          id
        ],
        role: id === "script" ? "working" : "result",
      })),
    );
    await run();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.files.map((file) => file.id).sort()).toEqual([
      "chart",
      "note",
      "page",
      "script",
    ]);
    expect(calls[0]?.files.find((file) => file.id === "page")).toMatchObject({
      by: "himawari",
      title: "全球简报",
    });
    expect(calls[0]?.files.find((file) => file.id === "chart")?.opening).toBeNull();
    expect(await listed("photos")).toEqual(["photos|IMG_0001.jpg|null", "photos|chart.png|气温图"]);
    expect(await listed("files")).toEqual([
      "files|busy.txt|null",
      "files|global-brief-2026-12-19.html|全球简报",
      "files|note.txt|去大阪站的路线",
    ]);
    expect(await listed("working")).toEqual(["working|make.py|null"]);
    expect(await listed("finished")).toHaveLength(5);
    expect(await listed(null)).toHaveLength(6);

    expect(await listed(null, "去大阪站")).toEqual(["files|note.txt|去大阪站的路线"]);
    expect(await listed(null, "没有这个")).toEqual([]);
    await run();
    expect(calls).toHaveLength(1);
  });

  it("[ADR-0385] a new version keeps the part and the title of the last one until it is looked at", async () => {
    const { save, answers, run, listed } = await setup();
    await save("v1", { path: "make.py", kind: "code" }, "print(1)");
    answers.push((files) => files.map(({ id }) => ({ id, title: "生成脚本", role: "working" })));
    await run();
    await save("v2", { path: "make.py", kind: "code", runId: "run-3" }, "print(2)");
    expect(await listed("working")).toEqual(["working|make.py|生成脚本"]);
    answers.push((files) => files.map(({ id }) => ({ id, title: "记账脚本", role: "result" })));
    await run();
    expect(await listed("working")).toEqual([]);
    expect(await listed("files")).toEqual(["files|make.py|记账脚本"]);
  });

  it("[ADR-0385] asks again only for what the model left out and stops when it answers nothing", async () => {
    const { save, calls, answers, run, listed } = await setup();
    await save("one", {}, "一");
    await save("two", {}, "二");
    answers.push(
      (files) => files.slice(0, 1).map(({ id }) => ({ id, title: "第一个", role: "result" })),
      () => [],
    );
    await expect(run()).rejects.toThrow("FILE_LABELS_RESPONSE_INVALID");
    expect(calls.map(({ files }) => files.length)).toEqual([2, 1]);
    expect(await listed("files")).toHaveLength(2);
  });

  it("[ADR-0385] a file you sent never becomes a working file", async () => {
    const { save, answers, run, listed } = await setup();
    await save("sent", { source: "upload", path: "data.csv", kind: "data" }, "a,b");
    answers.push((files) => files.map(({ id }) => ({ id, title: "一份表格", role: "working" })));
    await run();
    expect(await listed("files")).toEqual(["files|data.csv|一份表格"]);
  });
});
