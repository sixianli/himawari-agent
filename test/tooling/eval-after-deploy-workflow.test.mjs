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
        "scripts/evals/eval.mjs": readFileSync(
          path.join(repository, "scripts/evals/eval.mjs"),
          "utf8",
        ),
      }).output,
    ).toBe("ready=true\n");
  });

  it("REVERSE: 上线的还是没有记成绩功能的旧版本，就跳过并写明原因，不算失败", () => {
    const decided = decide({
      "scripts/evals/eval.mjs": 'const VALUE_OPTIONS = new Set(["suite", "base", "record-to"]);',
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

  const examsStep = steps.find((step) => step.id === "exams");
  const examsWhen = (taken, { retake = "on", quotaLeft = true, refused = false } = {}) => {
    const checkout = mkdtempSync(path.join(tmpdir(), "exams-after-deploy-"));
    directories.push(checkout);
    mkdirSync(path.join(checkout, "scripts/evals"), { recursive: true });
    writeFileSync(
      path.join(checkout, "scripts/evals/eval.mjs"),
      `import { appendFileSync } from "node:fs";
const [, suite, ...rest] = process.argv.slice(2);
const carried = rest.includes("--carry");
appendFileSync(rest.at(-1), JSON.stringify({ suite, carried, sha: process.env.EVAL_INPUTS_SHA256, passed: false, questions: carried ? undefined : ${refused ? "null" : "[{}]"} }) + "\\n");
${refused ? 'console.log("Error: EVAL_VOID_REFUSED 有 3 问因为限流没答");' : ""}
process.exit(carried ? 0 : 1);
`,
    );
    writeFileSync(
      path.join(checkout, "scripts/evals/leave-quota-for-production.mjs"),
      `console.log("quota told"); process.exitCode = ${quotaLeft ? 0 : 1};`,
    );
    const rounds = path.join(checkout, "rounds.jsonl");
    const output = path.join(checkout, "output");
    for (const file of [rounds, output]) writeFileSync(file, "");
    const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", examsStep.run], {
      cwd: checkout,
      encoding: "utf8",
      env: {
        PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(checkout, "summary"),
        ROUNDS: rounds,
        RETAKE: retake,
        TAKEN_RECALL_PICK: taken["recall-pick"],
        TAKEN_MEMORY_USE: taken["memory-use"],
        SHA_RECALL_PICK: "sha-of-recall-pick",
        SHA_MEMORY_USE: "sha-of-memory-use",
      },
    });
    expect(child.status, child.stderr).toBe(0);
    return {
      rounds: readFileSync(rounds, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse),
      output: readFileSync(output, "utf8"),
      summary: readFileSync(path.join(checkout, "summary"), "utf8"),
    };
  };

  it("[I-261229-2yxe] 自动重考停着：不算指纹、不问模型、不记成绩，只写明停着", () => {
    expect(workflow.env.RETAKE).toBe("off");
    for (const id of ["inputs", "recall-pick", "memory-use"])
      expect(steps.find((step) => step.id === id).if).toContain("env.RETAKE == 'on'");
    const { rounds, output, summary } = examsWhen(
      { "recall-pick": "", "memory-use": "" },
      { retake: workflow.env.RETAKE },
    );
    expect(rounds).toEqual([]);
    expect(output).toBe("");
    expect(summary).toContain("recall-pick：自动重考先停着");
  });

  it("[I-261229-2yxe] 额度用完被拒的考试：不留成绩、不记成这周考过，写明原因；没变的那场照样沿用", () => {
    const { rounds, output, summary } = examsWhen(
      { "recall-pick": "", "memory-use": "true" },
      { refused: true },
    );
    expect(rounds).toMatchObject([{ suite: "memory-use", carried: true }]);
    expect(rounds).toHaveLength(1);
    expect(output).toBe("");
    expect(summary).toContain("recall-pick：这场没考成，不留成绩，也不算考过。EVAL_VOID_REFUSED");
  });

  it("[I-261229-2yxe] 套餐额度用到一半：该重考的也不考、不记成考过，写明原因；没变的照样沿用", () => {
    const { rounds, output, summary } = examsWhen(
      { "recall-pick": "", "memory-use": "true" },
      { quotaLeft: false },
    );
    expect(rounds).toMatchObject([{ suite: "memory-use", carried: true }]);
    expect(rounds).toHaveLength(1);
    expect(output).toBe("");
    expect(summary).toContain("recall-pick：该重考了，这次没考。quota told");
  });

  it("[ADR-0412-D6] 依据的东西没变、这周考过，就只记一笔沿用；变了才重考，没过线也送成绩并记下考过", () => {
    const { rounds, output } = examsWhen({ "recall-pick": "true", "memory-use": "" });
    expect(rounds).toMatchObject([
      { suite: "recall-pick", carried: true, sha: "sha-of-recall-pick" },
      { suite: "memory-use", carried: false, sha: "sha-of-memory-use" },
    ]);
    expect(output).toBe("memory-use=true\n");
  });

  it("[ADR-0412-D6] 每周定时跑一次；考过的记号带着指纹和第几周，换了哪个都重考", () => {
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.jobs.eval.if).toContain("github.event_name == 'schedule'");
    expect(workflow.jobs.judges.if).not.toContain("schedule");
    const { run } = steps.find((step) => step.id === "inputs");
    expect(run).toContain("--inputs");
    expect(run).toContain("%G-W%V");
  });
});
