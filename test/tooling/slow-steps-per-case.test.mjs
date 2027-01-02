import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const caseBudgetMilliseconds = 60_000 / 1.5;
const launchMilliseconds = 2_500;
const launchers = new Set(["runInstalled", "startAgent", "startService", "executable"]);

function crowdedCases(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const launchesIn = (node) => {
    let launches =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      launchers.has(node.expression.text)
        ? 1
        : 0;
    ts.forEachChild(node, (child) => {
      launches += launchesIn(child);
    });
    return launches;
  };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "it"
    ) {
      const launches = launchesIn(node);
      const expected = launches * launchMilliseconds;
      if (expected > caseBudgetMilliseconds)
        found.push(
          `TEST_CASE_TOO_SLOW ${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} 这条用例启动 ${launches} 次装好的程序，估计要 ${Math.round(expected / 1000)} 秒，最多 ${Math.round(caseBudgetMilliseconds / 1000)} 秒。每次启动约 ${launchMilliseconds / 1000} 秒，都算进 60 秒时限，机器一慢就超时。按它验证的事拆成几条用例，不调大时限。`,
        );
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function testFilesThatLaunch() {
  const listed = spawnSync(
    "git",
    ["grep", "-l", "--untracked", "-F", "runInstalled(", "--", "*.test.ts", "*.test.mjs"],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  return listed.stdout
    .split("\n")
    .filter((file) => file && path.basename(file) !== path.basename(import.meta.filename));
}

describe("a case leaves room under its time limit", () => {
  it("finds a case that launches too often, and accepts the same launches split over two cases", () => {
    const launch = (times) => 'runInstalled("himawari", []);'.repeat(times);
    expect(crowdedCases("crowded.test.ts", `it("a", () => { ${launch(17)} });`)).toEqual([
      expect.stringContaining("TEST_CASE_TOO_SLOW crowded.test.ts:1"),
    ]);
    expect(
      crowdedCases(
        "split.test.ts",
        `it("a", () => { ${launch(16)} }); it("b", () => { ${launch(1)} });`,
      ),
    ).toEqual([]);
  });

  it("keeps every case in the repository within its budget", () => {
    const files = testFilesThatLaunch();
    expect(files).toContain("test/integration/installable-node-services.test.ts");
    const problems = files.flatMap((file) =>
      crowdedCases(file, readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(problems).toEqual([]);
  });
});
