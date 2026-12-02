import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { vitestCounts } from "../../scripts/ci/execute.mjs";
import { workerDeathEvidence, workerExits } from "../../scripts/ci/vitest-exit-summary.mjs";

function runDyingSuite() {
  const root = mkdtempSync(path.join(tmpdir(), "vitest-worker-death-"));
  const exits = path.join(root, "exits");
  mkdirSync(exits);
  writeFileSync(
    path.join(root, "dies.test.mjs"),
    [
      'import { expect, it } from "vitest";',
      'it("before", () => expect(1).toBe(1));',
      'it("killed", async () => { await new Promise((r) => setTimeout(r, 20)); process.kill(process.pid, "SIGKILL"); });',
      'it("after", () => expect(1).toBe(1));',
    ].join("\n"),
  );
  writeFileSync(
    path.join(root, "lives.test.mjs"),
    'import { expect, it } from "vitest";\nit("fine", () => expect(1).toBe(1));\n',
  );
  writeFileSync(
    path.join(root, "vitest.config.mjs"),
    `export default { test: { pool: "forks", isolate: true, include: ["*.test.mjs"], setupFiles: [${JSON.stringify(path.join(repositoryRoot, "scripts/ci/vitest-exit-trace.mjs"))}] } };\n`,
  );
  const report = path.join(root, "report.json");
  const run = spawnSync(
    process.execPath,
    [
      path.join(repositoryRoot, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      root,
      "--config",
      path.join(root, "vitest.config.mjs"),
      "--reporter=json",
      `--outputFile.json=${report}`,
    ],
    { cwd: root, env: { ...process.env, HIMAWARI_VITEST_EXIT_TRACE: exits }, encoding: "utf8" },
  );
  return {
    root,
    exits,
    output: `${run.stdout}\n${run.stderr}`,
    report: JSON.parse(readFileSync(report, "utf8")),
  };
}

describe("测试子进程中途死掉", () => {
  it("CI 读报告时说出是哪个测试文件的子进程死了，而不是只报“报告自相矛盾”", () => {
    const { root, exits, report } = runDyingSuite();
    const previous = process.cwd();
    process.chdir(root);
    try {
      expect(() => vitestCounts(report)).toThrow("CI_TEST_WORKER_DIED:dies.test.mjs");
    } finally {
      process.chdir(previous);
    }
    expect(workerExits(exits, root)).toEqual([{ file: "dies.test.mjs", exit: "none" }]);
  }, 60_000);

  it("把 vitest 自己打印的子进程退出信息摘出来，写进 CI 的失败原因", () => {
    const { output } = runDyingSuite();
    const evidence = workerDeathEvidence(output);
    expect(evidence).toMatch(/worker|exited|SIGKILL/i);
    expect(workerDeathEvidence("all fine\nnothing here")).toBe("");
  }, 60_000);

  it("有测试真的失败时照旧按失败计数", () => {
    expect(
      vitestCounts({
        success: false,
        testResults: [{ assertionResults: [{ status: "failed" }, { status: "pending" }] }],
      }),
    ).toMatchObject({ failed: 1, skipped: 1 });
  });
});
