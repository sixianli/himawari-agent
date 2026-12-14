import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { validateAppleStepBudgets } from "../../scripts/ci/check-policy.mjs";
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
      /APPLE_STEP_BUDGET iphone steps may take \d+ minutes but the job stops at 310/u,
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
