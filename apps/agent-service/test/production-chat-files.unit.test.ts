import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { HostDirectoryGrant } from "@himawari-agent/application";
import {
  ATTACHED_FILE_CARD,
  ATTACHED_FILE_REASON_OLD_OFFICE,
  promptCatalogEntries,
  TOOL_PASSWORD_ASK,
  TOOL_RESULT_PASSWORD_ASK_LEFT,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  chatFileInlineTokens,
  chatFileName,
  placedPathsOfCard,
  renderChatFileCard,
} from "../src/production-chat-files.js";
import { COMPUTER_PLACE_FILE_SCRIPT } from "../src/production-computer-place-script.js";
import type { ProductionComputerPlacedFile } from "../src/production-computer-tools.js";
import { uploadedArtifact, uploadedFiles } from "../src/production-uploaded-files.js";

const run = promisify(execFile);
const roots: string[] = [];
const INLINE = chatFileInlineTokens(1_000_000);
const CARD = Math.floor(INLINE / 4);

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function place(name: string, content: string | Uint8Array) {
  const root = await mkdtemp(path.join(tmpdir(), "himawari-place-"));
  roots.push(root);
  await mkdir(path.join(root, "uploads", "thread-1"), { recursive: true });
  await writeFile(path.join(root, "uploads", "thread-1", ".u.part"), content);
  const { stdout } = await run(
    "python3",
    [
      "-I",
      "-c",
      COMPUTER_PLACE_FILE_SCRIPT,
      root,
      "uploads/thread-1",
      name,
      "uploads/thread-1/.u.part",
      String(INLINE),
      String(CARD),
      String(CARD),
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return { root, placed: JSON.parse(stdout) as ProductionComputerPlacedFile };
}

function memoryExport(): string {
  const lines = ["# 记忆导出", ""];
  for (let month = 1; month <= 12; month++)
    for (let day = 1; day <= 28; day++) {
      lines.push(`## 2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
      for (let entry = 0; entry < 100; entry++)
        lines.push(
          `- 第 ${entry} 条：今天和向日葵一起整理了记忆，记录编号 ${month}-${day}-${entry}`,
        );
    }
  lines.push("最后一行：12-28 的最后一条记录");
  return `${lines.join("\n")}\n`;
}

function estimatedTokens(text: string): number {
  const characters = [...text];
  const ascii = characters.filter((character) => character.charCodeAt(0) < 128).length;
  return Math.ceil(ascii / 4) + characters.length - ascii;
}

const grant = { displayPath: "/srv/work" } as HostDirectoryGrant;

describe("把用户发来的文件放进电脑（电脑里跑的放文件程序）", () => {
  it("2.5 MB 的长文件不整份给模型：给行数、开头和带行号的标题目录，文件卡远小于直接放全文的上限", async () => {
    const text = memoryExport();
    expect(Buffer.byteLength(text)).toBeGreaterThan(2_500_000);
    const { root, placed } = await place("andy-memory-export.md", text);
    const lines = text.split("\n").slice(0, -1);
    expect(placed.path).toBe("uploads/thread-1/andy-memory-export.md");
    expect(await readFile(path.join(root, placed.path), "utf8")).toBe(text);
    expect(placed.text).toBeUndefined();
    expect(placed.lines).toBe(lines.length);
    expect(lines[(placed.lines ?? 0) - 1]).toBe("最后一行：12-28 的最后一条记录");
    for (const [line, title] of placed.outline ?? []) expect(lines[line - 1]).toBe(title);
    expect(placed.outline?.[0]).toEqual([1, "# 记忆导出"]);
    expect(placed.omittedHeadings).toBeGreaterThan(0);
    expect(text.startsWith(placed.head ?? "x")).toBe(true);
    const card = renderChatFileCard({ grant, bytes: Buffer.byteLength(text), placed });
    expect(card).toContain("/srv/work/uploads/thread-1/andy-memory-export.md");
    expect(card).toContain(`共 ${lines.length} 行`);
    expect(card).toContain("read");
    expect(estimatedTokens(card)).toBeLessThan(INLINE);
    expect(estimatedTokens(text)).toBeGreaterThan(100 * INLINE);
  });

  it("[ADR 0427] LINE 导出的长聊天一行不少地放进电脑，并叫模型要总结整份时读到最后一行", async () => {
    const chat = Array.from(
      { length: 20_000 },
      (_, index) => `10:${String(index % 60).padStart(2, "0")}\t小林\t第 ${index + 1} 句`,
    ).join("\n");
    const { root, placed } = await place("[LINE] 和小林的聊天.txt", chat);
    expect(await readFile(path.join(root, placed.path), "utf8")).toBe(chat);
    expect(placed.lines).toBe(20_000);
    const card = renderChatFileCard({ grant, bytes: Buffer.byteLength(chat), placed });
    expect(card).toContain("共 20000 行");
    expect(card).not.toContain("第 20000 句");
    expect(card).toContain("总结整份时，一段一段读到最后一行");
  });

  it("反向：几 KB 的小文件全文直接进消息，不用再去读", async () => {
    const { placed } = await place("笔记.md", "# 周会\n- 下周三交方案\n");
    expect(placed.text).toBe("# 周会\n- 下周三交方案\n");
    const card = renderChatFileCard({ grant, bytes: 30, placed });
    expect(card).toContain("/srv/work/uploads/thread-1/笔记.md");
    expect(card).toContain("- 下周三交方案");
  });

  it("GB18030 编码的文本照样读得懂，旁边放一份 UTF-8 文字版", async () => {
    const gb = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xca, 0xbc, 0xc7, 0x0a]);
    const { root, placed } = await place("旧笔记.txt", gb);
    expect(placed.encoding).toBe("gb18030");
    expect(placed.text).toBe("中文笔记\n");
    expect(placed.textPath).toBe("uploads/thread-1/旧笔记.txt.txt");
    expect(await readFile(path.join(root, placed.textPath ?? ""), "utf8")).toBe("中文笔记\n");
    expect(renderChatFileCard({ grant, bytes: gb.length, placed })).toContain(
      "转出的文字版在 /srv/work/uploads/thread-1/旧笔记.txt.txt",
    );
  });

  it("不是文字的文件照实说读不了，不编内容", async () => {
    const { placed } = await place("photo.raw", new Uint8Array([0, 1, 2, 3, 0, 255, 254]));
    expect(placed.unreadable).toBe("binary");
    const card = renderChatFileCard({ grant, bytes: 7, placed });
    expect(card).toContain("它不是文字文件");
    expect(card).toContain("/srv/work/uploads/thread-1/photo.raw");
  });

  it("同名文件不覆盖前一个，后一个加编号", async () => {
    const { root } = await place("a.md", "第一份\n");
    await writeFile(path.join(root, "uploads", "thread-1", ".u.part"), "第二份\n");
    const { stdout } = await run("python3", [
      "-I",
      "-c",
      COMPUTER_PLACE_FILE_SCRIPT,
      root,
      "uploads/thread-1",
      "a.md",
      "uploads/thread-1/.u.part",
      String(INLINE),
      String(CARD),
      String(CARD),
    ]);
    expect((JSON.parse(stdout) as ProductionComputerPlacedFile).path).toBe(
      "uploads/thread-1/a (2).md",
    );
    expect((await readdir(path.join(root, "uploads", "thread-1"))).sort()).toEqual([
      "a (2).md",
      "a.md",
    ]);
  });
});

describe("[ADR-0382] 同一个附件再放一次", () => {
  async function again(root: string, content: string) {
    await writeFile(path.join(root, "uploads", "thread-1", ".u.part"), content);
    const { stdout } = await run("python3", [
      "-I",
      "-c",
      COMPUTER_PLACE_FILE_SCRIPT,
      root,
      "uploads/thread-1",
      "合同.html",
      "uploads/thread-1/.u.part",
      String(INLINE),
      String(CARD),
      String(CARD),
      "reuse",
    ]);
    return (JSON.parse(stdout) as ProductionComputerPlacedFile).path;
  }

  it("内容一样就用已经在那里的那份，不多出一份；内容不一样照样另存", async () => {
    const { root } = await place("合同.html", "<p>第一版</p>");
    expect(await again(root, "<p>第一版</p>")).toBe("uploads/thread-1/合同.html");
    expect(await again(root, "<p>第二版</p>")).toBe("uploads/thread-1/合同 (2).html");
    const names = await readdir(path.join(root, "uploads", "thread-1"));
    expect(names.filter((name) => name.endsWith(".html")).sort()).toEqual([
      "合同 (2).html",
      "合同.html",
    ]);
    expect(names.filter((name) => name.endsWith(".part"))).toEqual([]);
  });
});

describe("文件卡的大小上限和文件名", () => {
  it("够小就直接放全文的上限按模型现算：百万上下文的模型是 7,500 token，没有上下文窗口时一律给文件卡", () => {
    expect(chatFileInlineTokens(1_000_000)).toBe(7_500);
    expect(chatFileInlineTokens(64_000)).toBe(Math.floor((64_000 - 16_384) / 2 / 20));
    expect(chatFileInlineTokens(undefined)).toBe(0);
  });

  it("文件名去掉路径分隔、引号和控制字符，不以点开头", () => {
    expect(chatFileName("../合同/第一页.pdf")).toBe("_合同_第一页.pdf");
    expect(chatFileName('a"b<c>.md')).toBe("a_b_c_.md");
    expect(chatFileName("...")).toBe("file");
  });
});

describe("“照片和文件”登记用户发来的原件", () => {
  it("新的文件标签带着原件，登记成原来的类型、能下载原样文件", () => {
    const [file] = uploadedFiles(
      '看看\n\n<file name="合同.docx" ref="payload:card" bytes="2048" kind="word" original="payload:chat-file:abc"/>',
    );
    expect(file).toEqual({
      name: "合同.docx",
      ref: "payload:card",
      bytes: 2048,
      kind: "word",
      original: "payload:chat-file:abc",
    });
    expect(uploadedArtifact(file as NonNullable<typeof file>)).toEqual({
      path: "合同.docx",
      kind: "document",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  });

  it("超过保存上限没留原件的，照实登记成没有副本", () => {
    const [file] = uploadedFiles(
      '<file name="录像.mov" ref="payload:card" bytes="99000000" kind="file" original=""/>',
    );
    expect(file?.original).toBeNull();
  });

  it("反向：旧标签（没有原件）照旧登记转出的文字", () => {
    const [file] = uploadedFiles(
      '<file name="报告.pdf" ref="payload:text" bytes="10" kind="pdf"/>',
    );
    expect(file?.original).toBeUndefined();
    expect(uploadedArtifact(file as NonNullable<typeof file>)).toEqual({
      path: "报告.pdf.txt",
      kind: "document",
      mediaType: "text/plain",
    });
  });
});

describe("从文件卡读回文件放在电脑哪里", () => {
  const place = (name: string, more: Partial<ProductionComputerPlacedFile>) =>
    placedPathsOfCard(
      renderChatFileCard({
        grant,
        bytes: 2048,
        placed: {
          path: `uploads/thread-1/${name}`,
          textPath: null,
          kind: "pdf",
          encoding: null,
          ...more,
        },
      }),
      "thread-1",
    );

  it("原件和转出的文字版都认得出，全文、长文件、读不了的三种卡都一样", () => {
    const textPath = "uploads/thread-1/a.pdf.txt";
    expect(
      place("a.pdf", { textPath, lines: 1, text: "你的电脑里：/uploads/thread-1/别的" }),
    ).toEqual(["uploads/thread-1/a.pdf", textPath]);
    expect(place("a.pdf", { textPath, lines: 9, head: "开头" })).toEqual([
      "uploads/thread-1/a.pdf",
      textPath,
    ]);
    expect(place("a (2).zip", { unreadable: "binary" })).toEqual(["uploads/thread-1/a (2).zip"]);
  });

  it("反向：没放进电脑的、别的对话的，一个都不认", () => {
    expect(
      placedPathsOfCard("用户发来了这个文件（1 KB），但你的电脑现在没准备好", "thread-1"),
    ).toEqual([]);
    expect(
      placedPathsOfCard("这个文件完整放在你的电脑里：/w/uploads/thread-2/a，大小 1 KB", "thread-1"),
    ).toEqual([]);
  });
});

describe("文件卡的文字登记在提示词目录里", () => {
  it("[ADR-0409] 请用户填密码的文字登记在目录里，算 Himawari 自己写的", () => {
    expect(promptCatalogEntries().map(({ id }) => id)).toContain(TOOL_PASSWORD_ASK.id);
    expect(TRUSTED_PROMPT_TEXTS).toContain(TOOL_RESULT_PASSWORD_ASK_LEFT.text);
  });

  it("文件卡模板在目录里，固定文字算 Himawari 自己写的、不被当成外来资料", () => {
    const ids = promptCatalogEntries().map((entry) => entry.id);
    expect(ids).toContain(ATTACHED_FILE_CARD.id);
    expect(ids.filter((id) => id.startsWith("files.attached."))).toHaveLength(11);
    expect(TRUSTED_PROMPT_TEXTS).toContain(ATTACHED_FILE_REASON_OLD_OFFICE.text);
  });
});
