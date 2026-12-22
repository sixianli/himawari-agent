import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { packagesImportedBy, validateJobPackages } from "../../scripts/ci/job-packages.mjs";

const files = {
  "scripts/a.mjs": 'import { b } from "./lib/b.mjs";\nimport fs from "node:fs";\n',
  "scripts/lib/b.mjs": 'import {\n  one,\n  two,\n} from "../c.mjs";\n',
  "scripts/c.mjs": 'import ts from "typescript";\n',
  "scripts/alone.mjs": 'import { b } from "./alone-lib.mjs";\nawait import("vitest/node");\n',
  "scripts/alone-lib.mjs": "export const b = 1;\n",
  "scripts/again.mjs": 'export { x } from "yaml";\nimport "zod";\n',
};
const read = (file) => files[file];
const workflow = (...runs) =>
  stringify({ jobs: { work: { steps: runs.map((run) => ({ run })) } } });

describe("没装依赖的作业不能运行要用 npm 包的脚本", () => {
  it("顺着相对引用一路找到 npm 包，写出是哪条引用链", () => {
    expect(packagesImportedBy("scripts/a.mjs", read)).toEqual([
      ["scripts/a.mjs", "scripts/lib/b.mjs", "scripts/c.mjs", "typescript"],
    ]);
    expect(packagesImportedBy("scripts/again.mjs", read).map((trail) => trail.at(-1))).toEqual([
      "yaml",
      "zod",
    ]);
    expect(packagesImportedBy("scripts/alone.mjs", read)).toEqual([]);
  });

  it("没先 npm ci 就运行时拦下，先装了或用不到 npm 包就放行", () => {
    expect(() =>
      validateJobPackages({ "x.yml": workflow('node scripts/a.mjs "$SHA"') }, read),
    ).toThrow(
      "JOB_RUNS_WITHOUT_PACKAGES x.yml/work runs scripts/a.mjs before npm ci, but scripts/a.mjs -> scripts/lib/b.mjs -> scripts/c.mjs -> typescript",
    );
    expect(() =>
      validateJobPackages({ "x.yml": workflow("npm ci --no-audit", "node scripts/a.mjs") }, read),
    ).not.toThrow();
    expect(() =>
      validateJobPackages({ "x.yml": workflow("node scripts/alone.mjs") }, read),
    ).not.toThrow();
  });

  it("现在每个工作流都过；整套 iPhone 测试收尾那一步改回引用检查脚本时会拦下", () => {
    const directory = path.join(repositoryRoot, ".github/workflows");
    const workflows = Object.fromEntries(
      readdirSync(directory).map((name) => [
        name,
        readFileSync(path.join(directory, name), "utf8"),
      ]),
    );
    const real = (file) => {
      const absolute = path.join(repositoryRoot, file);
      return existsSync(absolute) ? readFileSync(absolute, "utf8") : undefined;
    };
    expect(() => validateJobPackages(workflows, real)).not.toThrow();
    const settle = "scripts/ci/main-iphone-settle.mjs";
    expect(JSON.stringify(parse(workflows["main-iphone.yml"]).jobs.verdict.steps)).toContain(
      settle,
    );
    const broken = (file) =>
      file === settle
        ? real(file).replace("changelog-fragment-files.mjs", "check-changelog-fragments.mjs")
        : real(file);
    const only = { "main-iphone.yml": workflows["main-iphone.yml"] };
    expect(() => validateJobPackages(only, broken)).toThrow(
      /JOB_RUNS_WITHOUT_PACKAGES main-iphone\.yml\/verdict .* -> typescript is an npm package/u,
    );
  });
});
