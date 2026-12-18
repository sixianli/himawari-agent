import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  e2eBudgetShare,
  e2eStepName,
  e2eWorstMinutes,
  validateAppleE2eBudget,
  validateAppleStepBudgets,
} from "../../scripts/ci/check-policy.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
const workflow = parse(text);
const iphone = workflow.jobs.iphone;
const measured = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "test/tooling/fixtures/apple-iphone-step-minutes.json"),
    "utf8",
  ),
);
const shownName = (step) => step.name ?? `Run ${step.uses}`;

function edited(change) {
  const copy = parse(text);
  change(copy.jobs.iphone);
  return stringify(copy);
}

describe("apple/iphone 每一步都有自己的时限，加起来不超过作业时限", () => {
  it("现在的工作流通过", () => {
    expect(() => validateAppleStepBudgets(text)).not.toThrow();
  });

  it("有一步没写时限就拦下", () => {
    const missing = edited((job) => {
      delete job.steps.find((step) => step.run === "clients/apple/scripts/e2e.sh")[
        "timeout-minutes"
      ];
    });
    expect(() => validateAppleStepBudgets(missing)).toThrow(
      /APPLE_STEP_BUDGET .*has no timeout-minutes/u,
    );
  });

  it("像 PR 1111 那样加一步 30 分钟的审计却不调作业时限，就拦下", () => {
    const grown = edited((job) => {
      job.steps.push({ name: "再审一遍", "timeout-minutes": 30, run: "true" });
    });
    expect(() => validateAppleStepBudgets(grown)).toThrow(
      new RegExp(
        `APPLE_STEP_BUDGET iphone steps may take \\d+ minutes but the job stops at ${iphone["timeout-minutes"]}`,
        "u",
      ),
    );
  });

  it.each(measured.runs.map((run) => [run.run, run]))(
    "运行 %s 里每一步的实际用时都在它的时限内，整轮也在作业时限内",
    (_, run) => {
      const budgets = new Map(
        iphone.steps.map((step) => [shownName(step), step["timeout-minutes"]]),
      );
      for (const { step, minutes } of run.steps) {
        expect(budgets.has(step), step).toBe(true);
        expect(minutes, step).toBeLessThanOrEqual(budgets.get(step));
      }
      const total = run.steps.reduce((sum, step) => sum + step.minutes, 0);
      expect(total).toBeLessThanOrEqual(iphone["timeout-minutes"]);
      if (run.stoppedAt !== null) expect(total).toBeGreaterThanOrEqual(run.stoppedAt);
    },
  );
});

describe("端到端那一步的时限按实测定，用例多了会在 PR 上被拦（事故 I-261215-lg8l）", () => {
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
  const withLimit = (minutes) =>
    edited((job) => {
      job.steps.find((step) => step.name === e2eStepName)["timeout-minutes"] = minutes;
    });
  const casesTotal = (text) => (text.match(/^ {4}func test\w+\(/gmu) ?? []).length;
  const withCases = (count) =>
    `${Array.from({ length: count }, (_, index) => `    func testCase${index}() async throws {}`).join("\n")}\n`;

  it("现在的工作流、现在的用例数通过，并且改完时限后每一步加起来仍在作业时限内", () => {
    expect(() => validateAppleE2eBudget(text, swift, e2eMeasured)).not.toThrow();
    expect(() => validateAppleStepBudgets(text)).not.toThrow();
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
    const limit = parse(text).jobs.iphone.steps.find((step) => step.name === e2eStepName)[
      "timeout-minutes"
    ];
    let largest = casesTotal(swift);
    while (e2eWorstMinutes(e2eMeasured, largest + 1).minutes <= limit * e2eBudgetShare)
      largest += 1;
    expect(() => validateAppleE2eBudget(text, withCases(largest), e2eMeasured)).not.toThrow();
    expect(() => validateAppleE2eBudget(text, withCases(largest + 1), e2eMeasured)).toThrow(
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
