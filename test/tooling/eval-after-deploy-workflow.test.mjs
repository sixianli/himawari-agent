import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const repository = path.resolve(import.meta.dirname, "../..");
const workflow = parse(
  readFileSync(path.join(repository, ".github/workflows/eval-after-deploy.yml"), "utf8"),
);
const steps = workflow.jobs.eval.steps;
const capable = steps.find((step) => step.id === "capable");
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function decide(files) {
  const checkout = mkdtempSync(path.join(tmpdir(), "eval-after-deploy-"));
  directories.push(checkout);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    writeFileSync(path.join(checkout, file), content);
  }
  const output = path.join(checkout, "output");
  const summary = path.join(checkout, "summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", capable.run], {
    cwd: checkout,
    encoding: "utf8",
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  expect(child.status, child.stderr).toBe(0);
  return { output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
}

describe("上线后评测工作流 [I-261209-09wb]", () => {
  it("上线的版本会记成绩时才往下跑", () => {
    expect(
      decide({
        "scripts/evals/round-transport.mjs": "",
        "scripts/evals/eval.mjs": 'const VALUE_OPTIONS = new Set(["record-to"]);',
      }).output,
    ).toBe("ready=true\n");
  });

  it("REVERSE: 上线的还是没有记成绩功能的旧版本，就跳过并写明原因，不算失败", () => {
    const decided = decide({
      "scripts/evals/eval.mjs": 'const VALUE_OPTIONS = new Set(["suite", "base", "max-usd"]);',
    });
    expect(decided.output).toBe("ready=false\n");
    expect(decided.summary).toContain("还没有记成绩的功能");
  });

  it("判断之后的每一步都只在这一版会记成绩时运行", () => {
    const after = steps
      .slice(steps.indexOf(capable) + 1)
      .filter((step) => !step.if?.includes("always()"));
    expect(after.length).toBeGreaterThan(0);
    for (const step of after) expect(step.if).toContain("steps.capable.outputs.ready == 'true'");
  });
});
