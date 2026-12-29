import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { safeFileName, UniquePaths } from "../src/data-pack/pack-names.ts";
import { memorySource, type PackSource } from "../src/data-pack/pack-source.ts";
import { checkText, textEncodingOf } from "../src/data-pack/pack-text.ts";
import { ZipFileWriter } from "../src/data-pack/zip-file-writer.ts";

const directories: string[] = [];
const scratch = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "himawari-pack-"));
  directories.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const policy = createDataExportTextPolicy();
const KEY = `sk-proj-${"a1B2c3D4e5F6".repeat(4)}`;

async function textOf(source: PackSource): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const chunk of source.read()) parts.push(chunk);
  return Buffer.concat(parts).toString("utf8");
}

const PYTHON_READER = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as pack:
    assert pack.testzip() is None
    print(json.dumps([[item.filename, item.file_size, item.compress_type, item.extract_version] for item in pack.infolist()]))
`;
const readWithPython = (file: string) =>
  JSON.parse(execFileSync("python3", ["-I", "-c", PYTHON_READER, file], { encoding: "utf8" })) as [
    string,
    number,
    number,
    number,
  ][];

describe("边写边存的压缩包", () => {
  it("中文名、压缩和不压缩的文件都能被别的解压程序原样读出来", async () => {
    const file = path.join(scratch(), "pack.zip");
    const writer = await ZipFileWriter.create(file, { modifiedAt: "2026-12-22T01:02:04.000Z" });
    const long = "重复的话。".repeat(50_000);
    await writer.add({
      name: "包/聊天.md",
      expectedBytes: bytes(long).byteLength,
      compress: true,
      content: memorySource(bytes(long)).read(),
    });
    await writer.add({
      name: "包/照片.png",
      expectedBytes: 4,
      compress: false,
      content: [new Uint8Array([1, 2]), new Uint8Array([3, 4])],
    });
    const summary = await writer.finish();
    const raw = new Uint8Array(readFileSync(file));
    expect(summary).toEqual({ entries: 2, sizeBytes: raw.byteLength });
    expect(raw.byteLength).toBeLessThan(bytes(long).byteLength / 10);
    const read = unzipSync(raw);
    expect(new TextDecoder().decode(read["包/聊天.md"])).toBe(long);
    expect(read["包/照片.png"]).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(readWithPython(file)).toEqual([
      ["包/聊天.md", bytes(long).byteLength, 8, 20],
      ["包/照片.png", 4, 0, 20],
    ]);
  });

  it("超过老格式上限时改用大文件格式，Python 照样读得出", async () => {
    const file = path.join(scratch(), "wide.zip");
    const writer = await ZipFileWriter.create(file, {
      modifiedAt: "2026-12-22T01:02:04.000Z",
      zip64From: 2048,
    });
    const large = new Uint8Array(5000).fill(7);
    for (const name of ["a.bin", "b.bin"])
      await writer.add({
        name,
        expectedBytes: large.byteLength,
        compress: false,
        content: [large],
      });
    await writer.add({ name: "c.txt", expectedBytes: 2, compress: true, content: [bytes("ok")] });
    await writer.finish();
    expect(readWithPython(file)).toEqual([
      ["a.bin", 5000, 0, 45],
      ["b.bin", 5000, 0, 45],
      ["c.txt", 2, 8, 45],
    ]);
  });

  it("写到一半失败的文件不留在包里，后面的照常", async () => {
    const file = path.join(scratch(), "pack.zip");
    const writer = await ZipFileWriter.create(file, { modifiedAt: "2026-12-22T01:02:04.000Z" });
    const broken = async function* () {
      yield bytes("half");
      throw new Error("READ_FAILED");
    };
    for (const compress of [true, false])
      await expect(
        writer.add({ name: "broken", expectedBytes: 8, compress, content: broken() }),
      ).rejects.toThrow("READ_FAILED");
    await writer.add({ name: "good", expectedBytes: 4, compress: false, content: [bytes("good")] });
    await writer.finish();
    expect(readWithPython(file)).toEqual([["good", 4, 0, 20]]);
  });
});

describe("文件里的密钥", () => {
  it("没有密钥的文字原样放，有密钥的换成占位符，读不出文字的说读不出", async () => {
    expect(await checkText(memorySource(bytes("今天买菜")), policy)).toEqual({ kind: "clean" });
    const checked = await checkText(memorySource(bytes(`备注 ${KEY} 结束`)), policy);
    if (checked.kind !== "masked") throw new Error(checked.kind);
    const masked = await textOf(checked.source);
    expect(masked).not.toContain(KEY);
    expect(masked).toContain("备注");
    expect(checked.source.bytes).toBe(bytes(masked).byteLength);
    expect(await checkText(memorySource(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), policy)).toEqual(
      { kind: "not_text" },
    );
  });

  it("认得出国标和 UTF-16 的文字，里面的密钥一样遮住", async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`钥匙 ${KEY}`, "utf16le")]);
    const gb = Buffer.concat([Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x20]), Buffer.from(KEY)]);
    expect(await textEncodingOf(memorySource(utf16))).toBe("utf-16le");
    expect(await textEncodingOf(memorySource(gb))).toBe("gb18030");
    for (const [content, word] of [
      [utf16, "钥匙"],
      [gb, "你好"],
    ] as const) {
      const checked = await checkText(memorySource(content), policy);
      if (checked.kind !== "masked") throw new Error(checked.kind);
      const masked = await textOf(checked.source);
      expect(masked).toContain(word);
      expect(masked).not.toContain(KEY);
    }
  });

  it("大文件分段检查时，压在分段处的密钥也遮得住，别的字一个不少", async () => {
    const limits = { pieceCharacters: 1000, seamCharacters: 200 };
    for (let lead = 700; lead < 1100; lead += 7) {
      const text = `${"x".repeat(lead)} ${KEY} ${"y\n".repeat(900)}`;
      const checked = await checkText(memorySource(bytes(text)), policy, limits);
      if (checked.kind !== "masked") throw new Error(`${lead}`);
      expect(await textOf(checked.source)).toBe(policy.mask(text));
    }
  });
});

describe("包里的文件名", () => {
  it("去掉会跑出目录或各系统不认的写法，重名的加序号", () => {
    expect(safeFileName("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeFileName("a:b*c?.txt")).toBe("a_b_c_.txt");
    expect(safeFileName("CON.txt")).toBe("_CON.txt");
    expect(safeFileName("\u202egpj.exe")).toBe("gpj.exe");
    expect(safeFileName(" . ")).toBe("未命名");
    expect(Buffer.byteLength(safeFileName(`${"长".repeat(200)}.pdf`))).toBeLessThanOrEqual(180);
    const paths = new UniquePaths();
    expect(paths.take("照片", "a.png")).toBe("照片/a.png");
    expect(paths.take("照片", "A.PNG")).toBe("照片/A (2).PNG");
    expect(paths.take("文件", "a.png")).toBe("文件/a.png");
  });
});
