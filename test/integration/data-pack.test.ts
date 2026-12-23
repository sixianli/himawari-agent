import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  parsePortable,
  verifyChatExport,
  verifyIntegrity,
} from "@himawari-agent/persistence-sqlite";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDataPack,
  DATA_PACK_DISK_FULL,
  DATA_PACK_ROOT,
  type DataPackPorts,
  type DataPackProgress,
} from "../../apps/agent-service/src/data-pack/build-data-pack.ts";
import { seedThread } from "./chat-export-fixture.ts";
import {
  openSide,
  putPayload,
  SECRET_API_KEY,
  type Side,
  seedMemory,
} from "./data-export-fixture.ts";
import { seedAction, seedArtifact, storedPayloads } from "./data-pack-fixture.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const open: Side[] = [];
afterEach(() => {
  for (const side of open.splice(0)) {
    side.database.close();
    rmSync(side.directory, { recursive: true, force: true });
  }
});

async function seededSide(name: string): Promise<Side> {
  const side = await openSide(name);
  open.push(side);
  return side;
}

const noComputer: Pick<DataPackPorts, "documentText" | "copyFromComputer"> = {
  documentText: async () => ({ state: "unreadable", reason: "没有电脑。" }),
  copyFromComputer: async () => null,
};

async function pack(
  side: Side,
  ports: Partial<DataPackPorts> = {},
  more: { readonly freeBytes?: () => Promise<number> } = {},
) {
  side.database.pragma("wal_checkpoint(TRUNCATE)");
  const target = path.join(side.directory, "pack.zip");
  const progress: DataPackProgress[] = [];
  const summary = await buildDataPack({
    databasePath: path.join(side.directory, "product.sqlite"),
    scope: { ownerId: side.ownerId, agentId: side.agentId },
    policy: createDataExportTextPolicy(),
    workDirectory: path.join(side.directory, "work"),
    target,
    now: () => "2026-12-22T00:00:00.000Z",
    onProgress: (step) => progress.push(step),
    ports: {
      protector: side.protector,
      readPayload: async (ref) => {
        const payload = await storedPayloads(side).get(ref);
        if (!payload) return null;
        const { ownerId, agentId } = side;
        return {
          contentType: payload.contentType,
          bytes: await side.protector.unprotect({ ownerId, agentId, payload }),
        };
      },
      ...noComputer,
      ...ports,
    },
    ...more,
  });
  const raw = unzipSync(new Uint8Array(readFileSync(target)));
  const files = new Map(
    Object.entries(raw).map(([name, content]) => [name.slice(DATA_PACK_ROOT.length + 1), content]),
  );
  const text = (name: string) => {
    const content = files.get(name);
    if (!content) throw new Error(`${name} 不在包里：${[...files.keys()].join("\n")}`);
    return new TextDecoder().decode(content);
  };
  const under = (directory: string) =>
    new Map(
      [...files]
        .filter(([name]) => name.startsWith(`${directory}/`))
        .map(([name, content]) => [name.slice(directory.length + 1), content]),
    );
  return { summary, files, text, under, progress };
}

const tag = (name: string, ref: string, kind = "text") =>
  `<file name="${name}" ref="${ref}" bytes="10" kind="${kind}"/>`;

describe("全部导出的压缩包", () => {
  it("[P1-6] 聊天、文件、做过的事、记忆和规则都在一个包里，记忆那份还能导回来", async () => {
    const side = await seededSide("pack-all");
    await putPayload(
      side,
      "ref-photo",
      `data:image/png;base64,${PNG.toString("base64")}`,
      "private",
      "text/x-himawari-image",
    );
    await putPayload(side, "ref-note", "买菜清单：番茄", "private", "text/x-himawari-attachment");
    await putPayload(side, "ref-made", "# 报告\n第二版", "private", "text/markdown");
    await seedThread(side, "thread-a", {
      title: "周末",
      messages: [
        {
          text: `看这个\n${tag("海边.heic", "ref-photo", "image")}\n${tag("清单.txt", "ref-note")}`,
        },
        { text: "报告写好了" },
      ],
    });
    await seedArtifact(side, {
      path: "海边.heic",
      copyRef: "ref-photo",
      uploadRef: "ref-photo",
      kind: "image",
      mediaType: "image/png",
    });
    await seedArtifact(side, { path: "清单.txt", copyRef: "ref-note", uploadRef: "ref-note" });
    await seedArtifact(side, { path: "out/报告.md", copyRef: "ref-note", version: 1 });
    await seedArtifact(side, { path: "out/报告.md", copyRef: "ref-made", version: 2 });
    side.database
      .prepare("UPDATE thread_messages SET run_id = 'run-thread-a' WHERE id = 'thread-a-m2'")
      .run();
    await seedMemory(side, { id: "memory-1", text: "喜欢海边" });
    seedAction(side, {
      id: "action-1",
      title: "看海",
      detail: "建了一个日程",
      reason: "你上周说想看海",
    });

    const { summary, files, text, under, progress } = await pack(side);

    expect(summary).toMatchObject({
      chatMessages: 2,
      files: 3,
      actions: 1,
      memories: 1,
      withheld: 0,
      leftOut: 0,
    });
    expect(files.get("照片和文件/2026-11/海边.heic.png")).toEqual(new Uint8Array(PNG));
    expect(text("照片和文件/2026-11/清单.txt")).toBe("买菜清单：番茄");
    expect(text("照片和文件/2026-11/报告.md")).toBe("# 报告\n第二版");
    expect(text("做过的事/做过的事.md")).toContain("看海");
    expect(text("做过的事/做过的事.md")).toContain("为什么：你上周说想看海");
    expect(JSON.parse(text("做过的事/data/actions.jsonl"))).toMatchObject({
      reason: "你上周说想看海",
    });
    const portable = under("记忆和规则");
    verifyIntegrity(portable, side.migrationSequence);
    parsePortable(portable, side.migrationSequence);
    const chats = under("聊天");
    verifyChatExport(chats, side.migrationSequence);
    const thread = JSON.parse(text("聊天/data/threads.jsonl"));
    expect(thread.messages[0].attachments.map((file: { path: string }) => file.path)).toEqual([
      "照片和文件/2026-11/海边.heic.png",
      "照片和文件/2026-11/清单.txt",
    ]);
    expect(thread.messages[1].attachments).toMatchObject([
      { name: "报告.md", path: "照片和文件/2026-11/报告.md" },
    ]);
    const chatFile = [...chats.keys()].find((name) => name.startsWith("chats/")) ?? "";
    const target = /\[清单\.txt\]\(([^)]+)\)/u.exec(text(`聊天/${chatFile}`))?.[1] ?? "";
    expect(
      files.has(path.posix.join("聊天", path.posix.dirname(chatFile), decodeURIComponent(target))),
    ).toBe(true);
    expect(text("没放进去的.md")).toContain("1 个旧版本");
    expect(progress.at(-1)?.stage).toBe("finishing");
    expect(
      progress.some(({ stage, done, total }) => stage === "files" && done === 3 && total === 3),
    ).toBe(true);
  });

  it("[P1-6] 假密码放在聊天、文本文件、文档和做过的事里，整个包里一处都搜不到，也写明了换过哪些", async () => {
    const side = await seededSide("pack-secret");
    await putPayload(side, "ref-env", `KEY=${SECRET_API_KEY}\nNAME=海`, "private", "text/plain");
    await putPayload(side, "ref-doc", "%PDF 假的", "private", "application/pdf");
    await seedThread(side, "thread-a", {
      title: null,
      messages: [{ text: `我的钥匙是 ${SECRET_API_KEY}` }, { text: "收到" }],
    });
    await seedArtifact(side, { path: "settings.env", copyRef: "ref-env", uploadRef: "ref-env" });
    await seedArtifact(side, {
      path: "合同.pdf",
      copyRef: "ref-doc",
      uploadRef: "ref-doc",
      kind: "pdf",
      mediaType: "application/pdf",
    });
    await seedMemory(side, { id: "memory-1", text: `钥匙 ${SECRET_API_KEY}` });
    seedAction(side, {
      id: "action-1",
      title: `设 ${SECRET_API_KEY}`,
      detail: `用了 ${SECRET_API_KEY}`,
      reason: `因为 ${SECRET_API_KEY}`,
    });
    const { summary, files, text } = await pack(side, {
      documentText: async () => ({ state: "text", text: `甲方密钥 ${SECRET_API_KEY}` }),
    });
    for (const [name, content] of files) {
      expect(new TextDecoder().decode(content), name).not.toContain(SECRET_API_KEY);
      expect(name).not.toContain(SECRET_API_KEY);
    }
    expect(text("照片和文件/2026-11/settings.env")).toContain("NAME=海");
    expect(text("照片和文件/2026-11/合同.pdf.txt")).toContain("甲方密钥");
    expect(files.has("照片和文件/2026-11/合同.pdf")).toBe(false);
    const left = text("没放进去的.md");
    for (const name of [
      "settings.env",
      "合同.pdf",
      "聊天里的 1 段话",
      "做过的事里的 3 处",
      "记忆和规则里的 2 处",
    ])
      expect(left).toContain(name);
    expect(summary.withheld).toBe(8);
  });

  it("[P1-6] 大文件从电脑里取；取不到、存丢了、没存过的都写进“没放进去的”，不算放进来了", async () => {
    const side = await seededSide("pack-missing");
    await seedThread(side, "thread-a", {
      title: null,
      messages: [
        { text: `${tag("大视频.mov", "ref-big")}\n${tag("没登记.txt", "ref-never")}` },
        { text: "好" },
      ],
    });
    await seedArtifact(side, {
      path: "大视频.mov",
      copyRef: null,
      uploadRef: "ref-big",
      kind: "other",
      mediaType: "video/quicktime",
      bytes: 7,
    });
    await seedArtifact(side, { path: "out/数据.bin", copyRef: null });
    await seedArtifact(side, { path: "out/丢了.txt", copyRef: "ref-lost" });
    await seedArtifact(side, { path: "out/删了.txt", copyRef: "ref-gone", deleted: true });
    const asked: string[][] = [];
    const { summary, files, text } = await pack(side, {
      copyFromComputer: async ({ paths, target, expectedBytes }) => {
        asked.push([...paths]);
        if (expectedBytes !== 7) return null;
        writeFileSync(target, "0123456");
        return 7;
      },
    });
    expect(text("照片和文件/2026-11/大视频.mov")).toBe("0123456");
    expect(asked[0]?.slice(0, 2)).toEqual([
      "uploads/thread-a/大视频.mov",
      "uploads/thread-a/大视频 (2).mov",
    ]);
    expect(asked[1]).toEqual(["out/数据.bin"]);
    expect(summary).toMatchObject({ files: 1, leftOut: 3 });
    const left = text("没放进去的.md");
    for (const name of ["数据.bin", "丢了.txt", "没登记.txt"]) expect(left).toContain(name);
    expect(left).not.toContain("删了.txt");
    expect([...files.keys()].filter((name) => name.startsWith("照片和文件/"))).toHaveLength(1);
  });

  it("[P1-6] 服务器空间不够时不开始写，也不留半个包", async () => {
    const side = await seededSide("pack-disk");
    mkdirSync(path.join(side.directory, "work"), { recursive: true });
    await expect(pack(side, {}, { freeBytes: async () => 1024 })).rejects.toThrow(
      DATA_PACK_DISK_FULL,
    );
    expect(() => readFileSync(path.join(side.directory, "pack.zip"))).toThrow();
  });
});
