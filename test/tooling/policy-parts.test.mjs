import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = parse(readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8"));
const checkPolicy = (...args) =>
  spawnSync(process.execPath, ["scripts/ci/check-policy.mjs", "--base", "HEAD", ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

describe("工作流和测试清单的核对跟别的静态检查一起跑", () => {
  it("只有静态检查作业核对，工作流和测试清单一次都核对到，不另起作业", () => {
    const run = readFileSync(path.join(repositoryRoot, "scripts/ci/run.mjs"), "utf8");
    const calls = run.split("scripts/ci/check-policy.mjs").slice(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(0, calls[0].indexOf("]"))).not.toContain("--part");
    expect(run.indexOf('checkId === "static"')).toBeLessThan(
      run.indexOf("scripts/ci/check-policy.mjs"),
    );
    expect(run.indexOf("scripts/ci/check-policy.mjs")).toBeLessThan(
      run.indexOf('checkId === "security"'),
    );
    expect(Object.keys(workflow.jobs)).not.toContain("policy");
  });

  it("两部分各自只做自己那一半，合起来等于不带参数时的全部检查", () => {
    const workflows = checkPolicy("--part", "workflows");
    expect(workflows.status, workflows.stderr).toBe(0);
    const first = JSON.parse(workflows.stdout);
    expect(first.parts).toEqual(["workflows"]);
    expect(first.files).toBeUndefined();
    const tests = checkPolicy("--part", "tests");
    expect(tests.status, tests.stderr).toBe(0);
    const second = JSON.parse(tests.stdout);
    expect(second.parts).toEqual(["tests"]);
    expect(second.files).toBeGreaterThan(0);
    const unknown = checkPolicy("--part", "runners");
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("CI_POLICY_PART_UNKNOWN");
  }, 60_000);
});
