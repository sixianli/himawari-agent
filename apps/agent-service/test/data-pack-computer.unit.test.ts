import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import { createDataPackComputer } from "../src/data-pack/pack-computer.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const COPIES_ITS_INPUT = '#!/bin/sh\nfor last; do :; done\ncat "$last"\n';

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), "himawari-pack-computer-"));
  directories.push(root);
  const workspace = path.join(root, "workspace");
  const programs = path.join(root, "bin");
  mkdirSync(workspace);
  mkdirSync(programs);
  writeFileSync(path.join(programs, "pandoc"), COPIES_ITS_INPUT);
  chmodSync(path.join(programs, "pandoc"), 0o755);
  const left = new Set<string>();
  const exec: UserComputers["exec"] = async (input) => {
    for (const argument of input.argv)
      if (argument.startsWith("/tmp/himawari-pack-")) left.add(argument);
    const [program = "", ...rest] = input.argv;
    const done = spawnSync(program, rest, {
      cwd: input.cwd,
      input: Buffer.from(input.stdin ?? []),
      env: { PATH: `${programs}:${process.env["PATH"] ?? ""}` },
      maxBuffer: input.maxOutputBytes * 2,
    });
    return {
      exitCode: done.status ?? -1,
      stdout: new Uint8Array(done.stdout.subarray(0, input.maxOutputBytes)),
      stderr: new Uint8Array(done.stderr),
      truncated: done.stdout.byteLength > input.maxOutputBytes,
    } as Awaited<ReturnType<UserComputers["exec"]>>;
  };
  const computer = createDataPackComputer({
    computers: { exec },
    ownerId: "owner",
    workspace,
    now: () => 0,
  });
  return {
    root,
    workspace,
    computer,
    leftovers: () => [...left].filter((name) => existsSync(name)),
  };
}

describe("导出时用它自己的电脑读文件", () => {
  it("大文件分几次取回，一个字节不差；大小对不上的不当成那个文件", async () => {
    const { root, workspace, computer } = localComputer();
    const content = Buffer.alloc(9 * 1024 * 1024 + 17);
    for (let index = 0; index < content.byteLength; index += 4096) content[index] = index % 251;
    writeFileSync(path.join(workspace, "重名.mov"), "别的文件");
    writeFileSync(path.join(workspace, "重名 (2).mov"), content);
    const target = path.join(root, "copy");
    const request = { paths: ["没有.mov", "重名.mov", "重名 (2).mov"], target };
    expect(await computer.copyFromComputer({ ...request, expectedBytes: 5 })).toBeNull();
    expect(existsSync(target)).toBe(false);
    expect(await computer.copyFromComputer({ ...request, expectedBytes: content.byteLength })).toBe(
      content.byteLength,
    );
    expect(readFileSync(target).equals(content)).toBe(true);
  });

  it("文档分几次送过去读出字，读完不在电脑里留副本", async () => {
    const { root, computer, leftovers } = localComputer();
    const file = path.join(root, "source");
    const text = "甲方密钥在第三页\n".repeat(220_000);
    writeFileSync(file, text);
    expect(await computer.documentText({ file, name: "合同.DOCX" })).toEqual({
      state: "text",
      text,
    });
    expect(leftovers()).toEqual([]);
  });

  it("老格式、打不开的、没有字的，都说清读不出，不当成没有密码", async () => {
    const { root, computer, leftovers } = localComputer();
    const file = path.join(root, "source");
    const reasonFor = async (name: string, content: string) => {
      writeFileSync(file, content);
      const read = await computer.documentText({ file, name });
      return read.state === "unreadable" ? read.reason : read.state;
    };
    expect(await reasonFor("旧.doc", "x")).toContain("老格式");
    expect(await reasonFor("坏.xlsx", "x")).toContain("打不开");
    expect(await reasonFor("扫描.docx", " \n")).toContain("没有能读出来的字");
    expect(leftovers()).toEqual([]);
  });
});
