import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  e2eBudgetShare,
  e2eWorstMinutes,
  pullRequestMacMinutes,
  validateAppleE2eBudget,
  validateAppleStepBudgets,
} from "../../scripts/ci/check-policy.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");
const text = read(".github/workflows/apple.yml");
const suite = read(".github/workflows/main-iphone.yml");

function edited(change) {
  const copy = parse(text);
  change(copy.jobs.iphone);
  return stringify(copy);
}

describe("合并前那台 Mac 最多占 30 分钟（ADR 0373）", () => {
  it("现在的工作流通过", () => {
    expect(() => validateAppleStepBudgets(text)).not.toThrow();
    expect(parse(text).jobs.iphone["timeout-minutes"]).toBe(pullRequestMacMinutes);
  });

  it("像 PR 1111 那样为加一步审计把作业时限调大，就拦下，并说该挪到哪", () => {
    const grown = edited((job) => {
      job["timeout-minutes"] = 60;
    });
    expect(() => validateAppleStepBudgets(grown)).toThrow(
      /APPLE_STEP_BUDGET iphone may hold a Mac for 60 minutes .* Move slow tests to \.github\/workflows\/main-iphone\.yml/u,
    );
  });

  it("有一步没写时限，或者时限和作业一样长，就拦下", () => {
    const build = (job) => job.steps.find((step) => String(step.run).includes("suite-build.sh"));
    for (const change of [
      (job) => delete build(job)["timeout-minutes"],
      (job) => {
        build(job)["timeout-minutes"] = pullRequestMacMinutes;
      },
    ])
      expect(() => validateAppleStepBudgets(edited(change))).toThrow(
        /APPLE_STEP_BUDGET iphone step .* needs its own timeout-minutes/u,
      );
  });

  it("测试没有赶在作业被取消之前收尾，就拦下", () => {
    const late = (minutes) =>
      edited((job) => {
        const step = job.steps.find((entry) => String(entry.run).includes("TESTS_UNTIL="));
        step.run = step.run.replace(/\d+ \* 60/u, `${minutes} * 60`);
      });
    expect(() => validateAppleStepBudgets(late(pullRequestMacMinutes))).toThrow(/TESTS_UNTIL/u);
    expect(() => validateAppleStepBudgets(late(pullRequestMacMinutes - 1))).not.toThrow();
  });
});

describe("合并后整套测试的时限按端到端实测定，用例多了会在 PR 上被拦（事故 I-261215-lg8l）", () => {
  const e2eMeasured = JSON.parse(
    readFileSync(
      path.join(repositoryRoot, "test/tooling/fixtures/apple-e2e-step-minutes.json"),
      "utf8",
    ),
  );
  const swift = readFileSync(
    path.join(repositoryRoot, "clients/apple/App/UITests/EndToEndTests.swift"),
    "utf8",
  );
  const limitOf = (workflow) => Number(/--minutes (\d+)/u.exec(workflow)[1]);
  const withLimit = (minutes) => suite.replaceAll(/--minutes \d+/gu, `--minutes ${minutes}`);
  const casesTotal = (text) => (text.match(/^ {4}func test\w+\(/gmu) ?? []).length;
  const withCases = (count) =>
    `${Array.from({ length: count }, (_, index) => `    func testCase${index}() async throws {}`).join("\n")}\n`;

  it("现在的工作流、现在的用例数通过；整套测试没写时限就拦下", () => {
    expect(() => validateAppleE2eBudget(suite, swift, e2eMeasured)).not.toThrow();
    expect(() =>
      validateAppleE2eBudget(suite.replaceAll(/ --minutes \d+/gu, ""), swift, e2eMeasured),
    ).toThrow(/APPLE_E2E_BUDGET main-iphone\.yml runs iphone-suite\.mjs without --minutes/u);
  });

  it("2026-12-14 当天有三次尝试被 35 分钟时限截断：时限还是 35 分钟就拦下，这是那三次的真实记录", () => {
    const stopped = e2eMeasured.runs.filter((run) => run.stoppedAt !== undefined);
    expect(stopped.map((run) => run.run).sort()).toEqual([49235042153, 49309108914, 49399527189]);
    expect(() => validateAppleE2eBudget(withLimit(35), swift, e2eMeasured)).toThrow(
      /APPLE_E2E_BUDGET the end-to-end step is limited to 35 minutes, but run \d+ attempt \d+ was stopped by a 35-minute limit/u,
    );
  });

  it("当天早上只有 19 个用例时，35 分钟的时限按最慢那台机器算也不够留 15% 余量", () => {
    expect(e2eWorstMinutes(e2eMeasured, 19).minutes).toBeGreaterThan(35 * e2eBudgetShare);
  });

  it("用例数加到预估最坏用时超过时限的 85% 就拦下，刚好不超过就放行", () => {
    const limit = limitOf(suite);
    let largest = casesTotal(swift);
    while (e2eWorstMinutes(e2eMeasured, largest + 1).minutes <= limit * e2eBudgetShare)
      largest += 1;
    expect(() => validateAppleE2eBudget(suite, withCases(largest), e2eMeasured)).not.toThrow();
    expect(() => validateAppleE2eBudget(suite, withCases(largest + 1), e2eMeasured)).toThrow(
      new RegExp(
        `APPLE_E2E_BUDGET \\d+ end-to-end cases on the slowest runner measured so far .* need \\d+ minutes, more than 85% of the step's ${limit}-minute limit`,
        "u",
      ),
    );
  });

  it("每条实测记录的每用例秒数都不超过预估用的最大值（预估没有漏掉已经见过的慢机器）", () => {
    const worst = e2eWorstMinutes(e2eMeasured, 1).secondsPerTest;
    for (const run of e2eMeasured.runs)
      expect(((run.stepMinutes - e2eMeasured.fixedMinutes) * 60) / run.tests).toBeLessThanOrEqual(
        worst,
      );
  });

  it("e2e.sh 收日志时只取卡顿自检要的几行、三份并行，宽的错误日志只在测试失败时才收", () => {
    const script = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");
    expect(script).not.toContain("--last 60m");
    expect(script).toMatch(/wait "\$\{log_jobs\[@\]\}"/u);
    expect(script).toMatch(
      /if \[ "\$status" -ne 0 \]; then\n\s+xcrun simctl spawn "\$udid" log show/u,
    );
    expect(script).toContain("IOS_E2E_PHASE_SECONDS");
  });
});
