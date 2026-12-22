import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { get, main, put, runName, shareRoot, treeDigest } from "../../scripts/ci/run-share.mjs";

let base;
let root;
const run = "7-1";
const tree = (name, files) => {
  const directory = path.join(base, name);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), content);
  }
  return directory;
};

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), "run-share-"));
  root = path.join(base, "share");
  mkdirSync(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("job 之间经 CI 服务器传文件", () => {
  it("放进去的目录按名字和摘要原样取回，目录给同组可写", async () => {
    const from = tree("from", { "result.json": "{}", "a/b.txt": "x" });
    const digest = await put({ root, run, name: "build-linux-x64", from });
    expect(digest).toBe(await treeDigest(from));
    const stored = path.join(root, run, "build-linux-x64");
    expect(statSync(path.join(root, run)).mode & 0o7777).toBe(0o2770);
    expect(statSync(path.join(stored, "a")).mode & 0o7777).toBe(0o2770);
    expect(statSync(path.join(stored, "a/b.txt")).mode & 0o777).toBe(0o660);
    expect(readdirSync(path.join(root, run))).toEqual(["build-linux-x64"]);
    const to = path.join(base, "to");
    await get({ root, run, name: "build-linux-x64", digest, to });
    expect(readFileSync(path.join(to, "a/b.txt"), "utf8")).toBe("x");
  });

  it("同名再放一次、名字不合规、目录为空、含链接时拒绝", async () => {
    const from = tree("from", { "r.json": "1" });
    await put({ root, run, name: "static-default", from });
    await expect(put({ root, run, name: "static-default", from })).rejects.toThrow(
      "CI_SHARE_ALREADY_PUBLISHED",
    );
    for (const name of ["../x", "Static", "", "a/b", "-a"])
      await expect(put({ root, run, name, from })).rejects.toThrow("CI_SHARE_NAME_INVALID");
    mkdirSync(path.join(base, "empty"));
    await expect(put({ root, run, name: "empty", from: path.join(base, "empty") })).rejects.toThrow(
      "CI_SHARE_EMPTY",
    );
    const linked = tree("linked", { "r.json": "1" });
    symlinkSync("/etc/passwd", path.join(linked, "leak"));
    await expect(put({ root, run, name: "linked", from: linked })).rejects.toThrow(
      "ARTIFACT_LINK_FORBIDDEN",
    );
    expect(existsSync(path.join(root, run, "linked"))).toBe(false);
  });

  it("内容被改、摘要不对、目录不存在、目标已存在时取回失败且不留半份文件", async () => {
    const from = tree("from", { "r.json": "1" });
    const digest = await put({ root, run, name: "build-linux-x64", from });
    writeFileSync(path.join(root, run, "build-linux-x64/r.json"), "2");
    const to = path.join(base, "to");
    await expect(get({ root, run, name: "build-linux-x64", digest, to })).rejects.toThrow(
      "CI_SHARE_DIGEST_MISMATCH:build-linux-x64",
    );
    expect(existsSync(to)).toBe(false);
    await expect(get({ root, run, name: "build-linux-x64", digest: "nothex", to })).rejects.toThrow(
      "CI_SHARE_DIGEST_INVALID",
    );
    await expect(get({ root, run, name: "missing", digest, to })).rejects.toThrow(
      "CI_SHARE_MISSING:missing",
    );
    mkdirSync(to);
    writeFileSync(path.join(root, run, "build-linux-x64/r.json"), "1");
    await expect(get({ root, run, name: "build-linux-x64", digest, to })).rejects.toThrow(
      "CI_SHARE_DESTINATION_EXISTS",
    );
  });

  it("复制后核对出错时也不留下半份文件", async () => {
    const digest = await put({
      root,
      run,
      name: "build-linux-x64",
      from: tree("from", { r: "1" }),
    });
    symlinkSync("/etc/passwd", path.join(root, run, "build-linux-x64/leak"));
    const to = path.join(base, "to");
    await expect(get({ root, run, name: "build-linux-x64", digest, to })).rejects.toThrow(
      "ARTIFACT_LINK_FORBIDDEN",
    );
    expect(existsSync(to)).toBe(false);
  });

  it("根目录、运行号必须可信", () => {
    expect(() => shareRoot({})).toThrow("CI_SHARE_ROOT_REQUIRED");
    expect(() => shareRoot({ HIMAWARI_CI_SHARE: "relative" })).toThrow("CI_SHARE_ROOT_REQUIRED");
    expect(() => shareRoot({ HIMAWARI_CI_SHARE: path.join(base, "nope") })).toThrow(
      "CI_SHARE_ROOT_INVALID",
    );
    symlinkSync(root, path.join(base, "alias"));
    expect(() => shareRoot({ HIMAWARI_CI_SHARE: path.join(base, "alias") })).toThrow(
      "CI_SHARE_ROOT_INVALID",
    );
    expect(shareRoot({ HIMAWARI_CI_SHARE: root })).toBe(root);
    expect(runName({ GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "3" })).toBe("9");
    expect(runName({ GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "1" })).toBe("9");
    for (const id of ["0", "9/..", "", "9\nx"])
      expect(() => runName({ GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: "1" })).toThrow(
        "CI_SHARE_RUN_ID_INVALID",
      );
  });

  it("命令行在另一个进程的 umask 下也建出同组可写的运行目录，并恢复原 umask", async () => {
    const env = {
      HIMAWARI_CI_SHARE: root,
      GITHUB_RUN_ID: "5",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_OUTPUT: path.join(base, "out"),
    };
    const previous = process.umask(0o022);
    try {
      const from = tree("from", { r: "1" });
      const line = await main(
        ["put", "--name", "coverage-default", "--from", from, "--output-key", "default"],
        env,
      );
      expect(line).toMatch(/^CI_SHARE_PUT coverage-default [0-9a-f]{64}$/u);
      expect(statSync(path.join(root, "5")).mode & 0o7777).toBe(0o2770);
      expect(readFileSync(env.GITHUB_OUTPUT, "utf8")).toMatch(/^default=[0-9a-f]{64}\n$/u);
      expect(process.umask()).toBe(0o022);
      await expect(main(["collect"], env)).rejects.toThrow("CI_SHARE_COMMAND_INVALID");
      await expect(main(["put", "--from", from], env)).rejects.toThrow(
        "CI_SHARE_PUT_INPUT_REQUIRED",
      );
    } finally {
      process.umask(previous);
    }
  });
});
