import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const caseTimeoutMilliseconds = 60_000;
const slowestMeasuredLaunchMilliseconds = 60_212 / 13;
const machineSlowdownAllowance = 1.8;
const launchesPerCase = Math.floor(
  caseTimeoutMilliseconds / (slowestMeasuredLaunchMilliseconds * machineSlowdownAllowance),
);
const launchers = new Set(["runInstalled", "startAgent", "startService", "executable"]);

function crowdedCases(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const countLaunches = (node) => {
    let count =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      launchers.has(node.expression.text)
        ? 1
        : 0;
    ts.forEachChild(node, (child) => {
      count += countLaunches(child);
    });
    return count;
  };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "it"
    ) {
      const launches = countLaunches(node);
      if (launches > launchesPerCase)
        found.push(
          `TEST_CASE_LAUNCHES_TOO_MANY ${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} 一条用例启动了 ${launches} 次装好的程序，最多 ${launchesPerCase} 次。每次在 CI 上要 4 到 5 秒，都算进这条用例的 60 秒，机器一慢就超时。按它验证的事拆成几条用例，不调大时限。`,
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

describe("a case launches the installed programs only a few times", () => {
  it("finds a case that launches too often and accepts one at the limit", () => {
    const launches = (count) => 'runInstalled("himawari", []);'.repeat(count);
    expect(
      crowdedCases("many.test.ts", `it("a", () => { ${launches(launchesPerCase + 1)} });`),
    ).toEqual([expect.stringContaining("TEST_CASE_LAUNCHES_TOO_MANY many.test.ts:1")]);
    expect(
      crowdedCases(
        "few.test.ts",
        `it("a", () => { ${launches(launchesPerCase)} }); it("b", () => { ${launches(1)} });`,
      ),
    ).toEqual([]);
  });

  it("keeps every case in the repository within the limit", () => {
    const files = testFilesThatLaunch();
    expect(files).toContain("test/integration/installable-node-services.test.ts");
    const problems = files.flatMap((file) =>
      crowdedCases(file, readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(problems).toEqual([]);
  });
});
