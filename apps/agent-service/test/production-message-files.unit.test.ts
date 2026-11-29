import type { ThreadArtifact, ThreadArtifactStorePort } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { threadMessageFilesReader } from "../src/production-message-files.js";

const artifact = (
  patch: Partial<ThreadArtifact> & { id: string; path: string },
): ThreadArtifact => ({
  threadId: "thread-1",
  runId: "run-1",
  toolCallId: "tool-1",
  source: "bash",
  kind: "web",
  mediaType: "text/html",
  sizeBytes: 10,
  sha256: null,
  version: 1,
  turn: 1,
  copyRef: "copy:1",
  overlapped: false,
  createdAt: "2026-11-29T16:00:00.000Z",
  deletedAt: null,
  ...patch,
});

const storeOf = (items: readonly ThreadArtifact[]): ThreadArtifactStorePort =>
  ({
    list: async () => ({ items, nextCursor: null }),
  }) as unknown as ThreadArtifactStorePort;

const message = (id: string, sequence: number, runId: string | null, role = "agent") =>
  ({ id, sequence, runId, role, status: "committed" }) as never;

const scope = { ownerId: "owner-1", agentId: "agent-1", threadId: "thread-1" } as never as {
  ownerId: never;
  agentId: never;
  threadId: string;
};

describe("回答下面的文件", () => {
  it("本轮的产物挂在这一轮最后一条回答上，其他轮和别的消息没有", async () => {
    const reader = threadMessageFilesReader(
      storeOf([
        artifact({ id: "a1", path: "snake.html" }),
        artifact({
          id: "a2",
          path: "notes/readme.md",
          kind: "document",
          mediaType: "text/markdown",
        }),
        artifact({ id: "b1", path: "other.html", runId: "run-2" }),
      ]),
    );
    const result = await reader.files({
      ...scope,
      messages: [
        message("m1", 1, "run-1", "owner"),
        message("m2", 2, "run-1"),
        message("m3", 3, "run-1"),
        message("m4", 4, "run-2"),
      ],
      moreMessagesFollow: false,
    });
    expect([...result.keys()].sort()).toEqual(["m3", "m4"]);
    expect(result.get("m3")).toEqual([
      { fileId: "a1", name: "snake.html", kind: "web", mediaType: "text/html", sizeBytes: 10 },
      {
        fileId: "a2",
        name: "readme.md",
        kind: "document",
        mediaType: "text/markdown",
        sizeBytes: 10,
      },
    ]);
    expect(result.get("m4")?.map((file) => file.name)).toEqual(["other.html"]);
  });

  it("同一路径只留最新版本；已删除和没有副本的不挂", async () => {
    const reader = threadMessageFilesReader(
      storeOf([
        artifact({ id: "v1", path: "game.html", version: 1 }),
        artifact({ id: "v2", path: "game.html", version: 2 }),
        artifact({ id: "gone", path: "gone.html", deletedAt: "2026-11-29T16:05:00.000Z" }),
        artifact({ id: "nocopy", path: "big.bin", copyRef: null, kind: "other" }),
      ]),
    );
    const result = await reader.files({
      ...scope,
      messages: [message("m1", 1, "run-1")],
      moreMessagesFollow: false,
    });
    expect(result.get("m1")?.map((file) => file.fileId)).toEqual(["v2"]);
  });

  it("反向：没有产物的轮次、用户上传的文件、分页被截在这一轮中间时都不挂", async () => {
    const reader = threadMessageFilesReader(storeOf([artifact({ id: "a1", path: "snake.html" })]));
    expect(
      (
        await reader.files({
          ...scope,
          messages: [message("m1", 1, "run-9")],
          moreMessagesFollow: false,
        })
      ).size,
    ).toBe(0);
    expect(
      (
        await reader.files({
          ...scope,
          messages: [message("m1", 1, "run-1")],
          moreMessagesFollow: true,
        })
      ).size,
    ).toBe(0);
    let origin: unknown;
    const spying = {
      list: async (query: { origin?: unknown }) => {
        origin = query.origin;
        return { items: [], nextCursor: null };
      },
    } as unknown as ThreadArtifactStorePort;
    await threadMessageFilesReader(spying).files({
      ...scope,
      messages: [message("m1", 1, "run-1")],
      moreMessagesFollow: false,
    });
    expect(origin).toBe("generated");
  });

  it("一条回答最多挂 20 个文件", async () => {
    const items = Array.from({ length: 30 }, (_, index) =>
      artifact({ id: `f${index}`, path: `f${String(index).padStart(2, "0")}.html` }),
    );
    const result = await threadMessageFilesReader(storeOf(items)).files({
      ...scope,
      messages: [message("m1", 1, "run-1")],
      moreMessagesFollow: false,
    });
    expect(result.get("m1")).toHaveLength(20);
  });
});
