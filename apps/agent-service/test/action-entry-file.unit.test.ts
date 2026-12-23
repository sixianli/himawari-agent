import type { ActionLedgerEntry, ThreadArtifact } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { ActionEntryDescriber } from "../src/action-entry-details.js";
import { FILE_CHANGE_CAPABILITY_REF } from "../src/production-file-changes.js";

const scope = { ownerId: "owner", agentId: "agent" } as never;

const version = (patch: Partial<ThreadArtifact> & { id: string; version: number }) =>
  ({
    threadId: "thread",
    runId: "run-1",
    toolCallId: "call-1",
    source: "bash",
    path: "game.html",
    kind: "web",
    mediaType: "text/html",
    sizeBytes: 10,
    sha256: null,
    turn: 1,
    copyRef: "copy",
    overlapped: false,
    createdAt: "2026-12-17T10:00:00.000Z",
    deletedAt: null,
    deletedRunId: null,
    deletedToolCallId: null,
    ...patch,
  }) as ThreadArtifact;

const entry = (patch: Partial<ActionLedgerEntry>) =>
  ({
    id: "file-change:1",
    ownerId: "owner",
    agentId: "agent",
    runId: "run-2",
    toolCallId: "call-2",
    step: "file:x",
    threadId: "thread",
    tool: "bash",
    capabilityRef: FILE_CHANGE_CAPABILITY_REF,
    detail: { zh: "改了 game.html", en: "Changed game.html", ja: "変更：game.html" },
    title: null,
    preview: "game.html",
    undo: "program",
    createdAt: "2026-12-17T12:00:00.000Z",
    state: "done",
    basis: "policy",
    basisRef: null,
    holdUntil: null,
    errorCode: null,
    settledAt: "2026-12-17T12:00:00.000Z",
    ...patch,
  }) as ActionLedgerEntry;

function describer(versions: ThreadArtifact[]) {
  return new ActionEntryDescriber({
    things: new Map(),
    output: async () => null,
    ask: async () => null,
    source: async () => undefined,
    sourceLabel: () => undefined,
    ruleSummary: async () => null,
    files: { scope, store: { versions: async () => versions } },
  });
}

describe("做过的事里的文件改动指向哪个文件版本", () => {
  it("改了已有文件：指向这一步做出的版本，标改了", async () => {
    const file = await describer([
      version({ id: "v1", version: 1 }),
      version({
        id: "v2",
        version: 2,
        runId: "run-2",
        toolCallId: "call-2",
        createdAt: "2026-12-17T12:00:00.000Z",
      }),
    ]).describe(entry({}), { undone: false });
    expect(file.file).toEqual({ fileId: "v2", change: "modified" });
  });

  it("后来整个文件被删了，早先这一步仍算改了，不算新建", async () => {
    const deleted = {
      deletedAt: "2026-12-17T13:00:00.000Z",
      deletedRunId: "run-3",
      deletedToolCallId: "call-3",
    };
    const file = await describer([
      version({ id: "v1", version: 1, ...deleted }),
      version({ id: "v2", version: 2, runId: "run-2", toolCallId: "call-2", ...deleted }),
    ]).describe(entry({}), { undone: false });
    expect(file.file).toEqual({ fileId: "v2", change: "modified" });
  });

  it("新建：之前没有活着的版本", async () => {
    const file = await describer([
      version({
        id: "v1",
        version: 1,
        deletedAt: "2026-12-17T11:00:00.000Z",
        deletedRunId: "run-0",
        deletedToolCallId: "call-0",
      }),
      version({
        id: "v2",
        version: 2,
        runId: "run-2",
        toolCallId: "call-2",
        createdAt: "2026-12-17T12:00:00.000Z",
      }),
    ]).describe(entry({}), { undone: false });
    expect(file.file).toEqual({ fileId: "v2", change: "created" });
  });

  it("删了：指向被这一步删掉的最新版本", async () => {
    const deleted = {
      deletedAt: "2026-12-17T12:00:00.000Z",
      deletedRunId: "run-2",
      deletedToolCallId: "call-2",
    };
    const file = await describer([
      version({ id: "v1", version: 1, ...deleted }),
      version({ id: "v2", version: 2, ...deleted }),
    ]).describe(entry({ detail: { zh: "删了 game.html", en: "", ja: "" } }), { undone: false });
    expect(file.file).toEqual({ fileId: "v2", change: "deleted" });
  });

  it("反向：别的动作、找不到对应版本都不给文件", async () => {
    const versions = [version({ id: "v1", version: 1 })];
    expect((await describer(versions).describe(entry({}), { undone: false })).file).toBeNull();
    expect(
      (
        await describer(versions).describe(entry({ capabilityRef: "memory.save" }), {
          undone: false,
        })
      ).file,
    ).toBeNull();
  });
});
