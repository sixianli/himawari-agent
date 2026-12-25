import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  bundledWorkerVariable,
  bundleSqliteWorker,
  sqliteWorker,
} from "../../scripts/ci/vitest-sqlite-worker.mjs";

let directory;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "vitest-sqlite-worker-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const importWorkspaceFile = (url, bundled) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--import",
        "./scripts/ci/ts-load-register.mjs",
        "--input-type=module",
        "--eval",
        `const loaded = await import(${JSON.stringify(url)}); console.log(JSON.stringify({ ...loaded, names: Object.keys(loaded) }));`,
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { ...process.env, [bundledWorkerVariable]: bundled },
      },
    ),
  );

describe("测试里的数据库工作线程加载预先合成的一个文件", () => {
  it("合成的文件不再引用仓库里别的源文件，出错时仍能指回原来的行", async () => {
    const file = await bundleSqliteWorker(directory);
    const code = readFileSync(file, "utf8");
    const imported = [...code.matchAll(/^import [^;]*?from "([^"]+)";$/gmu)].map((each) => each[1]);
    expect(imported).toContain("better-sqlite3");
    expect(imported.filter((name) => /^[./]|^@himawari-agent\//u.test(name))).toEqual([]);
    const map = fileURLToPath(/^\/\/# sourceMappingURL=(file:.*)$/mu.exec(code)[1]);
    expect(existsSync(map)).toBe(true);
    expect(JSON.parse(readFileSync(map, "utf8")).sources).toEqual(
      expect.arrayContaining([expect.stringContaining(path.basename(fileURLToPath(sqliteWorker)))]),
    );
  });

  it("加载时顶替原文件但保留原来的地址，迁移脚本照样按相对路径找得到", () => {
    const file = path.join(directory, "bundle.mjs");
    writeFileSync(file, 'export const from = "bundle"; export const base = import.meta.url;\n');
    expect(importWorkspaceFile(sqliteWorker.href, file)).toMatchObject({
      from: "bundle",
      base: sqliteWorker.href,
    });
  });

  it("反向：别的源文件不受影响，照旧从仓库里的原文件加载", () => {
    const file = path.join(directory, "bundle.mjs");
    writeFileSync(file, "export const from = 'bundle';\n");
    const other = new URL("sqlite-vector-extension.ts", sqliteWorker).href;
    const { names } = importWorkspaceFile(other, file);
    expect(names).toContain("loadVectorExtension");
    expect(names).not.toContain("from");
  });
});
