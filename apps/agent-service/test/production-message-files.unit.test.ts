import type {
  HandedBackArtifact,
  ThreadArtifact,
  ThreadArtifactStorePort,
} from "@himawari-agent/application";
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
  deletedRunId: null,
  deletedToolCallId: null,
  ...patch,
});

const storeOf = (
  items: readonly ThreadArtifact[],
  handedBack: readonly HandedBackArtifact[] = [],
): ThreadArtifactStorePort =>
  ({
    list: async () => ({ items, nextCursor: null }),
    handedBack: async ({ runIds }: { runIds: readonly string[] }) =>
      handedBack.filter(({ toRunId }) => runIds.includes(toRunId)),
  }) as unknown as ThreadArtifactStorePort;

const message = (
  id: string,
  sequence: number,
  runId: string | null,
  role = "agent",
  committedAt = "2026-11-29T16:01:00.000Z",
) => ({ id, sequence, runId, role, status: "committed", committedAt }) as never;

const answersOf = (all: readonly ReturnType<typeof message>[]) => ({
  listRunAnswers: async ({ runIds }: { runIds: readonly string[] }) =>
    (all as unknown as { runId: string; role: string; sequence: number }[])
      .filter((said) => said.role === "agent" && runIds.includes(said.runId))
      .sort((left, right) => left.sequence - right.sequence) as never,
});

const scope = { ownerId: "owner-1", agentId: "agent-1", threadId: "thread-1" } as never as {
  ownerId: never;
  agentId: never;
  threadId: string;
};

const filesUnder = async (
  artifacts: readonly ThreadArtifact[],
  thread: readonly ReturnType<typeof message>[],
  page: readonly ReturnType<typeof message>[] = thread,
) =>
  threadMessageFilesReader(storeOf(artifacts), answersOf(thread)).files({
    ...scope,
    messages: page,
  });

const at = (time: string) => `2026-11-29T${time}.000Z`;

describe("回答下面的文件", () => {
  it("[ADR-0376] 能上网的电脑做好的文件，挂在主对话告诉用户结果的那句话下面，不挂在别的轮次", async () => {
    const thread = [
      message("m1", 1, "run-asked", "agent", at("16:00:00")),
      message("m2", 2, "run-told", "agent", at("16:05:00")),
    ];
    const result = await threadMessageFilesReader(
      storeOf(
        [],
        [
          {
            toRunId: "run-told",
            artifact: artifact({
              id: "rent",
              path: "downloads/房租.csv",
              threadId: "thread-online",
              runId: "run-online",
              createdAt: at("16:04:00"),
            }),
          },
        ],
      ),
      answersOf(thread),
    ).files({ ...scope, messages: thread });
    expect([...result.keys()]).toEqual(["m2"]);
    expect(result.get("m2")?.map(({ name }) => name)).toEqual(["房租.csv"]);
  });

  it("[I-261216-dq00] 文件只挂在写完它之后这一轮说的第一句话下面；先发出去的无关提醒不挂（生产 12-15 那两轮原样重放）", async () => {
    const thread = [
      message("m817", 817, "run:inbox:5daa", "agent", "2026-12-15T06:26:41.067Z"),
      message("m820", 820, "run:inbox:5a43", "agent", "2026-12-15T09:11:04.381Z"),
    ];
    const result = await filesUnder(
      [
        artifact({
          id: "yard-v1",
          path: "yard-defense.html",
          runId: "run:inbox:5daa",
          sizeBytes: 10811,
          createdAt: "2026-12-15T06:26:37.106Z",
        }),
        artifact({
          id: "pvz-v2",
          path: "plants-vs-zombies.html",
          runId: "run:inbox:5daa",
          version: 2,
          createdAt: "2026-12-15T06:26:37.223Z",
          deletedAt: "2026-12-15T09:11:39.602Z",
        }),
        artifact({
          id: "yard-v2",
          path: "yard-defense.html",
          runId: "run:inbox:5a43",
          version: 2,
          sizeBytes: 10775,
          createdAt: "2026-12-15T09:11:35.839Z",
        }),
      ],
      thread,
    );
    expect(result.get("m817")?.map((file) => file.fileId)).toEqual(["yard-v1"]);
    expect(result.get("m817")?.map((file) => file.version)).toEqual([1]);
    expect(result.has("m820")).toBe(false);
  });

  it("[ADR-0443] 只是取来看的网上图片不挂到聊天里；反向：同一轮自己做的文件照样挂", async () => {
    const thread = [message("m1", 1, "run-1", "agent", at("16:05:00"))];
    const seen = artifact({
      id: "seen",
      path: "downloads/menu.png",
      source: "web",
      kind: "image",
      createdAt: at("16:01:00"),
    });
    const made = artifact({ id: "made", path: "snake.html", createdAt: at("16:02:00") });
    expect((await filesUnder([seen], thread)).size).toBe(0);
    const both = await filesUnder([seen, made], thread);
    expect(both.get("m1")?.map(({ fileId }) => fileId)).toEqual(["made"]);
  });

  it("一轮里先写文件再回答，文件挂在回答下面；一轮说了几次话，各自只挂之前刚写的文件", async () => {
    const thread = [
      message("m1", 1, "run-1", "owner", at("16:00:00")),
      message("m2", 2, "run-1", "agent", at("16:01:00")),
      message("m3", 3, "run-1", "agent", at("16:03:00")),
      message("m4", 4, "run-2", "agent", at("16:04:00")),
    ];
    const result = await filesUnder(
      [
        artifact({ id: "a1", path: "snake.html", createdAt: at("16:00:30") }),
        artifact({
          id: "a2",
          path: "notes/readme.md",
          kind: "document",
          mediaType: "text/markdown",
          createdAt: at("16:02:00"),
        }),
        artifact({ id: "b1", path: "other.html", runId: "run-2", createdAt: at("16:03:30") }),
      ],
      thread,
    );
    expect([...result.keys()].sort()).toEqual(["m2", "m3", "m4"]);
    expect(result.get("m2")).toEqual([
      {
        fileId: "a1",
        name: "snake.html",
        kind: "web",
        mediaType: "text/html",
        sizeBytes: 10,
        version: 1,
        path: "snake.html",
      },
    ]);
    expect(result.get("m3")?.map((file) => file.fileId)).toEqual(["a2"]);
    expect(result.get("m4")?.map((file) => file.name)).toEqual(["other.html"]);
  });

  it("分页把一轮的两句话分到两页时，文件只在它该挂的那一页出现一次", async () => {
    const thread = [
      message("m2", 2, "run-1", "agent", at("16:01:00")),
      message("m3", 3, "run-1", "agent", at("16:03:00")),
    ];
    const files = [artifact({ id: "a1", path: "snake.html", createdAt: at("16:00:30") })];
    const first = await filesUnder(files, thread, [thread[0] as never]);
    const second = await filesUnder(files, thread, [thread[1] as never]);
    expect(first.get("m2")?.map((file) => file.fileId)).toEqual(["a1"]);
    expect(second.size).toBe(0);
  });

  it("同一路径同一句话下只留最新版本；已删除和没有副本的不挂", async () => {
    const result = await filesUnder(
      [
        artifact({ id: "v1", path: "game.html", version: 1 }),
        artifact({ id: "v2", path: "game.html", version: 2 }),
        artifact({ id: "gone", path: "gone.html", deletedAt: "2026-11-29T16:05:00.000Z" }),
        artifact({ id: "nocopy", path: "big.bin", copyRef: null, kind: "other" }),
      ],
      [message("m1", 1, "run-1")],
    );
    expect(result.get("m1")?.map((file) => [file.fileId, file.version])).toEqual([["v2", 2]]);
  });

  it("反向：没有产物的轮次、写完以后这一轮再没说话、用户上传的文件都不挂", async () => {
    const files = [artifact({ id: "a1", path: "snake.html" })];
    expect((await filesUnder(files, [message("m1", 1, "run-9")])).size).toBe(0);
    expect(
      (await filesUnder(files, [message("m1", 1, "run-1", "agent", at("15:59:00"))])).size,
    ).toBe(0);
    let origin: unknown;
    const spying = {
      list: async (query: { origin?: unknown }) => {
        origin = query.origin;
        return { items: [], nextCursor: null };
      },
      handedBack: async () => [],
    } as unknown as ThreadArtifactStorePort;
    const thread = [message("m1", 1, "run-1")];
    await threadMessageFilesReader(spying, answersOf(thread)).files({ ...scope, messages: thread });
    expect(origin).toBe("generated");
  });

  it("一条回答最多挂 20 个文件", async () => {
    const items = Array.from({ length: 30 }, (_, index) =>
      artifact({ id: `f${index}`, path: `f${String(index).padStart(2, "0")}.html` }),
    );
    const result = await filesUnder(items, [message("m1", 1, "run-1")]);
    expect(result.get("m1")).toHaveLength(20);
  });
});
