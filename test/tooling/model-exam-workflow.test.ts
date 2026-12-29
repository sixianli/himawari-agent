import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MODEL_JOB_NEEDS } from "../../apps/agent-service/src/model-jobs.ts";

const repository = path.resolve(import.meta.dirname, "../..");
const workflow = parse(
  readFileSync(path.join(repository, ".github/workflows/model-exam.yml"), "utf8"),
);
const examine = workflow.jobs.exam.steps.find((step: { env?: Record<string, string> }) =>
  Boolean(step.env?.["EVAL_API_KEY"]),
);
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function sit(env: Record<string, string>, round: unknown) {
  const checkout = mkdtempSync(path.join(tmpdir(), "model-exam-"));
  directories.push(checkout);
  mkdirSync(path.join(checkout, "scripts/evals"), { recursive: true });
  const rounds = path.join(checkout, "rounds.jsonl");
  writeFileSync(
    path.join(checkout, "scripts/evals/eval.mjs"),
    [
      'import { writeFileSync } from "node:fs";',
      'writeFileSync("asked.json", JSON.stringify(process.argv.slice(2)));',
      `writeFileSync(process.env.ROUNDS, ${JSON.stringify(`${JSON.stringify(round)}\n`)});`,
    ].join("\n"),
  );
  const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", examine.run], {
    cwd: checkout,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"],
      HOME: checkout,
      EVAL_API_KEY: "loopback-fixture-key",
      EVAL_MODEL: "small",
      EVAL_LOG_DIR: path.join(checkout, "logs"),
      ROUNDS: rounds,
      CAP_USD: "0.5",
      GITHUB_STEP_SUMMARY: path.join(checkout, "summary"),
      ...env,
    },
  });
  return { child, checkout };
}

const sat = {
  exam: { model: "small", thinkingLevel: "low", questionsInSet: 2 },
  questions: [
    { id: "q1", ok: true, ms: 1, usd: 0.1 },
    { id: "q2", ok: false, ms: 1, usd: 0.2 },
  ],
};

const daily = parse(
  readFileSync(path.join(repository, ".github/workflows/model-exam-daily.yml"), "utf8"),
);

describe("每天看一次目录、出了新款自动考的工作流", () => {
  it("排好的每一场照同一个考试工作流开考，一场一场来，一场没考完就停", () => {
    const { exam } = daily.jobs;
    expect(daily.on.schedule).toHaveLength(1);
    expect(exam.uses).toBe("./.github/workflows/model-exam.yml");
    expect(exam.strategy).toMatchObject({ "max-parallel": 1, "fail-fast": true });
    expect(Object.keys(exam.with).sort()).toEqual(
      Object.keys(workflow.on.workflow_call.inputs).sort(),
    );
  });

  it("REVERSE: 没排出考试就不开考；排考试的那一步碰不到生产机的钥匙，读生产机的那一步碰不到模型密钥", () => {
    expect(daily.jobs.exam.if).toContain("!= '[]'");
    expect(daily.jobs.plan.environment).toBeUndefined();
    expect(JSON.stringify(daily.jobs.plan)).not.toContain("PROD_");
    expect(JSON.stringify(daily.jobs.candidates)).not.toContain("EVAL_");
  });

  it("套餐额度不够就写明原因、不排考试，不把这次运行弄红", () => {
    const quota = daily.jobs.plan.steps.find(({ id }: { id?: string }) => id === "quota");
    const directory = mkdtempSync(path.join(tmpdir(), "model-exam-quota-"));
    directories.push(directory);
    const output = path.join(directory, "output");
    const child = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", quota.run], {
      cwd: repository,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"],
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
      },
    });
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("left=false\n");
    const plan = daily.jobs.plan.steps.find(({ id }: { id?: string }) => id === "plan");
    expect(plan.if).toContain("steps.quota.outputs.left == 'true'");
    expect(daily.jobs.exam.if).toContain("exams != ''");
  });
});

describe("考模型的工作流", () => {
  it("按活挑模型用到的每套题都考得了，主对话的难题也在", () => {
    const { options } = daily.on.workflow_dispatch.inputs.suite;
    expect([...options].sort()).toEqual(
      ["auto", "hard-task", ...Object.values(MODEL_JOB_NEEDS).map(({ suite }) => suite)].sort(),
    );
  });

  it("考完写出答对几道、花了多少，并按写明的上限开考", () => {
    const { child, checkout } = sit({ SUITE: "memory-dream" }, sat);
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("small：考了 2/2 题，答对 1 道，每遍合计 0.300 美元");
    expect(JSON.parse(readFileSync(path.join(checkout, "asked.json"), "utf8"))).toEqual(
      expect.arrayContaining(["--exam", "--max-usd", "0.5"]),
    );
  });

  it("REVERSE: 没考完就报红，成绩送不到生产机", () => {
    expect(sit({ SUITE: "memory-dream" }, { questions: null }).child.status).not.toBe(0);
    expect(workflow.jobs.record.needs).toBe("exam");
  });

  it("拿着模型密钥的那一步碰不到生产机的钥匙，送成绩的那一步碰不到模型密钥", () => {
    expect(workflow.jobs.exam.environment).toBeUndefined();
    expect(JSON.stringify(workflow.jobs.exam)).not.toContain("PROD_");
    expect(JSON.stringify(workflow.jobs.record)).not.toContain("EVAL_");
  });
});
