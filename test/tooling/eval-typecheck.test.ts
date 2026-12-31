import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repository = path.resolve(import.meta.dirname, "../..");
const evals = path.join(repository, "scripts/evals");

function compile(...args: readonly string[]) {
  return spawnSync(process.execPath, ["node_modules/@typescript/native/bin/tsc", "-p", ...args], {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

describe("考试脚本都在合并前查类型", () => {
  it("npm run typecheck 会查 scripts/evals 下的每一个 .ts 文件", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8"));
    expect(scripts.typecheck).toContain("tsc -p tsconfig.evals.json");
    const checked = new Set(
      compile("tsconfig.evals.json", "--listFilesOnly")
        .stdout.split("\n")
        .map((file) => path.resolve(repository, file.trim())),
    );
    const written = readdirSync(evals, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => path.join(evals, file));
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((file) => !checked.has(file))).toEqual([]);
  });
});
