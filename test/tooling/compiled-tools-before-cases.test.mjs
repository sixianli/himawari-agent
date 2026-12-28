import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const compilingArgument = "sqlite-rsync";
const setupHooks = new Set(["beforeAll"]);

function compilesOutsideSetup(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node, insideSetup) => {
    if (ts.isStringLiteral(node) && node.text === compilingArgument && !insideSetup)
      found.push(
        `TEST_COMPILES_INSIDE_CASE ${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} 编译 sqlite3_rsync 要 20 到 40 秒，会算进用例的时限，机器一慢就超时。把它放进单独的 beforeAll，并给 240_000 毫秒。`,
      );
    const entersSetup =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      setupHooks.has(node.expression.text);
    ts.forEachChild(node, (child) => visit(child, insideSetup || entersSetup));
  };
  visit(tree, false);
  return found;
}

function testFilesThatCompile() {
  const listed = spawnSync(
    "git",
    ["grep", "-l", "--untracked", "-F", `"${compilingArgument}"`, "--", "*.test.ts", "*.test.mjs"],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  return listed.stdout
    .split("\n")
    .filter((file) => file && path.basename(file) !== path.basename(import.meta.filename));
}

describe("tests compile native tools before their cases start", () => {
  it("finds a compile inside a case and accepts one in beforeAll", () => {
    const build = 'spawnSync("bash", ["install-backup.sh", "sqlite-rsync"]);';
    expect(compilesOutsideSetup("case.test.ts", `it("backs up", () => { ${build} });`)).toEqual([
      expect.stringContaining("TEST_COMPILES_INSIDE_CASE case.test.ts:1"),
    ]);
    expect(compilesOutsideSetup("hook.test.ts", `beforeAll(() => { ${build} }, 240_000);`)).toEqual(
      [],
    );
  });

  it("keeps the sqlite3_rsync build out of every case in the repository", () => {
    const files = testFilesThatCompile();
    expect(files).toContain("test/integration/installable-node-services.test.ts");
    const problems = files.flatMap((file) =>
      compilesOutsideSetup(file, readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(problems).toEqual([]);
  });
});
