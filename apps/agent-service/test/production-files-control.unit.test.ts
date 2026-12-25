import { describe, expect, it } from "vitest";
import { ProductionFilesControl } from "../src/production-files-control.ts";

describe("ProductionFilesControl", () => {
  it("cuts a long file name to 256 and a long media type to 128 characters", async () => {
    const file = { id: "f1", threadId: "t1", path: `n/\u202E${"n".repeat(300)}`, kind: "document" };
    const control = new ProductionFilesControl({
      configuration: { ownerId: "o1", agentId: "a1" } as never,
      labels: { labels: async () => [] },
      store: {
        list: async () => ({
          items: [{ ...file, source: "bash", mediaType: `t/${"x".repeat(200)}`, sizeBytes: 1 }],
          nextCursor: null,
        }),
      } as never,
      threadTitle: async () => `\u202E${"t".repeat(300)}`,
      clock: { now: () => "2026-11-13T00:00:00.000Z" },
    });
    const snapshot = await control.query(
      { type: "files.list.read", scope: { ownerId: "o1", agentId: "a1" }, payload: {} } as never,
      { authentication: { ownerId: "o1" } } as never,
    );
    if (snapshot.type !== "files.list.snapshot") throw new Error(snapshot.type);
    const [entry] = snapshot.payload.files;
    expect([entry?.name.length, entry?.mediaType.length, entry?.threadTitle?.length]).toEqual([
      256, 128, 256,
    ]);
    expect(entry?.threadTitle?.startsWith("\uFFFDt")).toBe(true);
    expect(entry?.name.startsWith("\uFFFDn")).toBe(true);
  });

  it("reads each conversation title once per page and shows null when one title cannot be read", async () => {
    const asked: string[] = [];
    const item = (id: string, threadId: string) => ({
      id,
      threadId,
      path: `n/${id}.md`,
      kind: "document",
      source: "bash",
      mediaType: "text/markdown",
      sizeBytes: 1,
    });
    const control = new ProductionFilesControl({
      configuration: { ownerId: "o1", agentId: "a1" } as never,
      labels: { labels: async () => [] },
      store: {
        list: async () => ({
          items: [item("f1", "t-ok"), item("f2", "t-bad"), item("f3", "t-ok")],
          nextCursor: null,
        }),
      } as never,
      threadTitle: async (threadId: string) => {
        asked.push(threadId);
        if (threadId === "t-bad") throw new Error("PAYLOAD_UNREADABLE");
        return "周五去大阪";
      },
      clock: { now: () => "2026-11-13T00:00:00.000Z" },
    });
    const snapshot = await control.query(
      { type: "files.list.read", scope: { ownerId: "o1", agentId: "a1" }, payload: {} } as never,
      { authentication: { ownerId: "o1" } } as never,
    );
    if (snapshot.type !== "files.list.snapshot") throw new Error(snapshot.type);
    expect(snapshot.payload.files.map(({ threadTitle }) => threadTitle)).toEqual([
      "周五去大阪",
      null,
      "周五去大阪",
    ]);
    expect(asked).toEqual(["t-ok", "t-bad"]);
  });

  it("passes the name search to the store so a search finds files on later pages", async () => {
    const seen: unknown[] = [];
    const control = new ProductionFilesControl({
      configuration: { ownerId: "o1", agentId: "a1" } as never,
      labels: { labels: async () => [] },
      store: {
        list: async (input: { search: string | null; threadId: string | null }) => {
          seen.push([input.search, input.threadId]);
          return { items: [], nextCursor: null };
        },
      } as never,
      threadTitle: async () => null,
      clock: { now: () => "2026-11-13T00:00:00.000Z" },
    });
    const ask = (search: string | null) =>
      control.query(
        {
          type: "files.list.read",
          scope: { ownerId: "o1", agentId: "a1" },
          payload: { kind: null, origin: null, before: null, limit: 20, search },
        } as never,
        { authentication: { ownerId: "o1" } } as never,
      );
    await ask("大阪");
    await ask(null);
    expect(seen).toEqual([
      ["大阪", null],
      [null, null],
    ]);
  });

  describe("search by file content", () => {
    const artifact = (
      id: string,
      path: string,
      kind: string,
      createdAt: string,
      copyRef: string | null = `copy:${id}`,
    ) => ({
      id,
      threadId: "t1",
      path,
      kind,
      source: "bash",
      mediaType: "text/plain",
      sizeBytes: 20,
      version: 1,
      createdAt,
      deletedAt: null,
      copyRef,
    });
    const contents: Record<string, string> = {
      "copy:a": "今晚吃 Sukiyaki",
      "copy:b": "nothing here",
      "copy:c": "<html>sukiyaki game</html>",
      "copy:d": "sukiyaki in a deleted file",
    };
    const items = [
      artifact("a", "menu.md", "document", "2026-11-29T03:00:00.000Z"),
      artifact("b", "other.md", "document", "2026-11-29T02:00:00.000Z"),
      artifact("c", "snake.html", "web", "2026-11-29T01:00:00.000Z"),
      {
        ...artifact("d", "gone.md", "document", "2026-11-29T00:30:00.000Z"),
        deletedAt: "2026-11-29T05:00:00.000Z",
      },
      artifact("e", "photo.png", "image", "2026-11-29T00:20:00.000Z"),
      artifact("f", "sukiyaki-notes.txt", "document", "2026-11-29T00:10:00.000Z", null),
    ];
    const build = () => {
      const unprotected: string[] = [];
      const control = new ProductionFilesControl({
        configuration: { ownerId: "o1", agentId: "a1" } as never,
        labels: { labels: async () => [] },
        store: {
          list: async (input: { search: string | null }) => ({
            items:
              input.search === null
                ? items
                : items.filter((item) =>
                    item.path.toLowerCase().includes((input.search ?? "").toLowerCase()),
                  ),
            nextCursor: null,
          }),
        } as never,
        contentSearch: {
          payloads: () => ({ get: async (ref: string) => ({ ref }) as never }),
          protector: {
            unprotect: async ({ payload }: { payload: { ref: string } }) => {
              unprotected.push(payload.ref);
              return new TextEncoder().encode(contents[payload.ref] ?? "");
            },
          } as never,
        },
        threadTitle: async () => null,
        clock: { now: () => "2026-11-29T06:00:00.000Z" },
      });
      return { control, unprotected };
    };
    const run = async (control: ProductionFilesControl, search: string | null) => {
      const snapshot = await control.query(
        {
          type: "files.list.read",
          scope: { ownerId: "o1", agentId: "a1" },
          payload: { kind: null, origin: null, before: null, limit: 100, search },
        } as never,
        { authentication: { ownerId: "o1" } } as never,
      );
      if (snapshot.type !== "files.list.snapshot") throw new Error(snapshot.type);
      return snapshot.payload.files.map((file) => file.fileId);
    };

    it("按名字和文件里的字都能搜到，按时间从新到旧，忽略大小写", async () => {
      const { control } = build();
      expect(await run(control, "SUKIYAKI")).toEqual(["a", "c", "f"]);
    });

    it("反向：已删除的、图片、没有副本的文件不按内容搜；没有搜索词时不读任何文件内容", async () => {
      const { control, unprotected } = build();
      expect(await run(control, "sukiyaki")).not.toContain("d");
      expect(await run(control, "sukiyaki")).not.toContain("e");
      unprotected.length = 0;
      expect(await run(control, null)).toHaveLength(6);
      expect(unprotected).toEqual([]);
      expect(await run(control, "不存在的词")).toEqual([]);
    });
  });

  it("leaves a location the old app sent as a file out of the list but keeps a real file of the same name", async () => {
    const upload = (id: string, sizeBytes: number) => ({
      id,
      threadId: "t1",
      path: "我现在的位置",
      kind: "document",
      source: "upload",
      mediaType: "text/plain",
      sizeBytes,
      copyRef: `ref-${id}`,
      deletedAt: null,
    });
    const contents: Record<string, string> = {
      "ref-place": "Tokyo\nlat 35.68123, lon 139.76712 (±12 m)\n2026-11-29T08:15:02Z",
      "ref-note": "我现在的位置是公司三楼",
    };
    const control = new ProductionFilesControl({
      configuration: { ownerId: "o1", agentId: "a1" } as never,
      labels: { labels: async () => [] },
      store: {
        list: async () => ({
          items: [upload("place", 64), upload("note", 30)],
          nextCursor: null,
        }),
      } as never,
      contentSearch: {
        payloads: () => ({ get: async (ref: string) => ({ ref }) }) as never,
        protector: {
          unprotect: async ({ payload }: { payload: { ref: string } }) =>
            new TextEncoder().encode(contents[payload.ref] ?? ""),
        } as never,
      },
      threadTitle: async () => null,
      clock: { now: () => "2026-11-30T00:00:00.000Z" },
    });
    const snapshot = await control.query(
      { type: "files.list.read", scope: { ownerId: "o1", agentId: "a1" }, payload: {} } as never,
      { authentication: { ownerId: "o1" } } as never,
    );
    if (snapshot.type !== "files.list.snapshot") throw new Error(snapshot.type);
    expect(snapshot.payload.files.map(({ fileId }) => fileId)).toEqual(["note"]);
  });
});
