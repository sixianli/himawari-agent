import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = parse(
  readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
);
const script = path.join(repositoryRoot, "clients/apple/scripts/job-budget.sh");
const iphone = workflow.jobs.iphone;

function budget(minutesAgo, limit, percent) {
  return execFileSync("bash", [script, "测试", String(percent)], {
    encoding: "utf8",
    env: {
      ...process.env,
      APPLE_JOB_STARTED: String(Math.floor(Date.now() / 1000) - minutesAgo * 60),
      APPLE_JOB_MINUTES: String(limit),
    },
  });
}

describe("apple/iphone 快到时限时提前报警", () => {
  it("报警用的时限就是作业真正的时限", () => {
    expect(Number(iphone.env.APPLE_JOB_MINUTES)).toBe(iphone["timeout-minutes"]);
  });

  it("第一步就记下开始时刻，端到端测试前和作业结束时都报用时", () => {
    expect(iphone.steps[0].run).toContain("APPLE_JOB_STARTED=");
    const checks = iphone.steps.filter((step) => String(step.run ?? "").includes("job-budget.sh"));
    expect(checks.map((step) => step.run.split(" ").at(-1))).toEqual(["70", "80"]);
    const e2e = iphone.steps.findIndex((step) => step.run === "clients/apple/scripts/e2e.sh");
    expect(iphone.steps.indexOf(checks[0])).toBe(e2e - 1);
    expect(checks[1].if).toContain("always()");
  });

  it("没到比例只报用时，到了比例才发警告", () => {
    expect(budget(60, 150, 70)).not.toContain("::warning");
    expect(budget(110, 150, 70)).toContain("::warning title=apple/iphone 快到时限::");
  });
});
