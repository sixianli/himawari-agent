import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const caseBudgetMilliseconds = 60_000 / 1.5;
const launchMilliseconds = 2_500;
const leaseMilliseconds = Number(
  readFileSync(path.join(repositoryRoot, "apps/agent-service/src/service-main.ts"), "utf8")
    .match(/AUTHORITY_LEASE_DURATION_MS = ([\d_]+)/u)?.[1]
    ?.replaceAll("_", ""),
);
const launchers = new Set(["runInstalled", "startAgent", "startService", "executable"]);

function crowdedCases(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const slowSteps = (node) => {
    const steps = {
      launches:
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        launchers.has(node.expression.text)
          ? 1
          : 0,
      kills: ts.isStringLiteral(node) && node.text === "SIGKILL" ? 1 : 0,
    };
    ts.forEachChild(node, (child) => {
      const inside = slowSteps(child);
      steps.launches += inside.launches;
      steps.kills += inside.kills;
    });
    return steps;
  };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "it"
    ) {
      const { launches, kills } = slowSteps(node);
      const expected = launches * launchMilliseconds + kills * leaseMilliseconds;
      if (expected > caseBudgetMilliseconds)
        found.push(
          `TEST_CASE_TOO_SLOW ${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} 这条用例启动 ${launches} 次装好的程序、强杀 ${kills} 次服务，估计要 ${Math.round(expected / 1000)} 秒，最多 ${Math.round(caseBudgetMilliseconds / 1000)} 秒。强杀后再启动要先等写权租约到期（${leaseMilliseconds / 1000} 秒），每次启动约 ${launchMilliseconds / 1000} 秒，都算进 60 秒时限，机器一慢就超时。按它验证的事拆成几条用例，不调大时限。`,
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
  it("finds a case that both waits out a lease and launches a lot, and accepts either alone", () => {
    expect(leaseMilliseconds).toBeGreaterThan(0);
    const launches = 'runInstalled("himawari", []);'.repeat(10);
    const kill = 'await stopService(agent, "SIGKILL"); await startAgent();';
    expect(crowdedCases("both.test.ts", `it("a", async () => { ${launches} ${kill} });`)).toEqual([
      expect.stringContaining("TEST_CASE_TOO_SLOW both.test.ts:1"),
    ]);
    expect(
      crowdedCases(
        "apart.test.ts",
        `it("a", () => { ${launches} }); it("b", async () => { ${kill} });`,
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
