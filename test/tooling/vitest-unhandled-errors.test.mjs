import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { unhandledErrorsReporter } from "../../scripts/ci/vitest-exit-summary.mjs";

const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");

function runVitest(testSource) {
  const directory = mkdtempSync(path.join(tmpdir(), "unhandled-"));
  symlinkSync(path.join(repositoryRoot, "node_modules"), path.join(directory, "node_modules"));
  mkdirSync(path.join(directory, "reports"));
  writeFileSync(path.join(directory, "fixture.test.mjs"), testSource);
  const result = spawnSync(
    process.execPath,
    [
      path.join(repositoryRoot, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      directory,
      "--reporter=json",
      "--reporter=junit",
      `--reporter=${unhandledErrorsReporter}`,
      `--outputFile.json=${path.join(directory, "reports/out.json")}`,
      `--outputFile.junit=${path.join(directory, "reports/out.xml")}`,
      "fixture.test.mjs",
    ],
    { cwd: directory, encoding: "utf8", env: { ...process.env, CI: "true" } },
  );
  const report = JSON.parse(readFileSync(path.join(directory, "reports/out.json"), "utf8"));
  return { ...result, output: `${result.stdout}${result.stderr}`, report };
}

const noOneListens = `
import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
it("passes", async () => {
  setTimeout(() => new EventEmitter().emit("error", new Error("nobody listens to this emitter")), 5);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(1).toBe(1);
});
`;

describe("vitest 里没人接的错误必须出现在日志里", () => {
  it("测试全过、没人接的错误让退出码变 1、报告里 success 仍是 true，日志里必须看得到这个错误", () => {
    const run = runVitest(noOneListens);
    expect(run.status).toBe(1);
    expect(run.report.success).toBe(true);
    expect(run.report.numFailedTests).toBe(0);
    expect(run.output).toContain("CI_UNHANDLED_ERRORS count=1");
    expect(run.output).toContain("nobody listens to this emitter");
    expect(run.output).toContain("fixture.test.mjs");
  }, 60_000);

  it("一组测试在准备阶段就失败时，日志里写着是哪一组、为什么", () => {
    const run = runVitest(`
      import { beforeAll, describe, expect, it } from "vitest";
      describe("needs a server", () => {
        beforeAll(() => { throw new Error("the port was taken"); });
        it("asks it", () => expect(1).toBe(1));
      });
    `);
    expect(run.status).toBe(1);
    expect(run.report.testResults[0]).toMatchObject({ status: "failed", message: "" });
    expect(run.output).toContain("CI_SETUP_ERROR fixture.test.mjs > needs a server");
    expect(run.output).toContain("the port was taken");
  }, 60_000);

  it("没有没人接的错误时什么都不多打", () => {
    const run = runVitest(`
      import { expect, it } from "vitest";
      it("passes", () => expect(1).toBe(1));
    `);
    expect(run.status).toBe(0);
    expect(run.output).not.toMatch(/CI_UNHANDLED_ERROR|CI_SETUP_ERROR/u);
  }, 60_000);

  it("CI 里每一处起 vitest 的地方都带着这个报告器", () => {
    for (const file of ["scripts/ci/test.mjs", "scripts/ci/run.mjs"]) {
      const source = read(file);
      const withJson = source.match(/"--reporter=json"/gu)?.length ?? 0;
      const withReporter = source.match(/--reporter=\$\{unhandledErrorsReporter\}/gu)?.length ?? 0;
      expect(withJson, file).toBeGreaterThan(0);
      expect(withReporter, file).toBe(withJson);
    }
  });
});
